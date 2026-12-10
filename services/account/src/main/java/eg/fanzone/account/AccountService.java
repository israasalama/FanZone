package eg.fanzone.account;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.ApiRequest;
import eg.fanzone.platform.ApiRoute;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.ServiceRuntime;
import eg.fanzone.platform.Sql;

import java.io.IOException;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class AccountService {
    private static final String USER_FIELDS = "id, full_name, email, password_hash, role";
    private final Database database;
    private Tokens tokens;
    private IdentityDocuments documents;
    private String dummyHash;

    private AccountService(Database database) {
        this.database = database;
    }

    public static void main(String[] args) throws Exception {
        Database database = Database.fromEnvironment();
        AccountService account = new AccountService(database);
        ServiceRuntime.start("account", database, List.of(), Map.of(
                "/api/v1/auth", account::auth,
                "/internal/", account::internal), Map.of(), broker -> account.initialize());
    }

    private void initialize() throws SQLException {
        database.transaction(connection -> {
            Sql.update(connection, """
                    INSERT INTO account_secret (id, jwt_key, identity_key) VALUES (1, ?, ?)
                    ON DUPLICATE KEY UPDATE id = account_secret.id
                    """, Passwords.random(32), Passwords.random(32));
            Sql.one(connection, "SELECT jwt_key, identity_key FROM account_secret WHERE id=1", row -> {
                tokens = new Tokens(row.getBytes("jwt_key"));
                documents = new IdentityDocuments(row.getBytes("identity_key"));
                return true;
            });
            if (Sql.one(connection, "SELECT COUNT(*) FROM fan_user", row -> row.getInt(1)) == 0) {
                for (Registration fan : DemoAccounts.fans()) {
                    insert(connection, fan, "FAN");
                }
                insert(connection, DemoAccounts.admin(), "ADMIN");
            }
            // The account_secret row above serializes initialization across Account instances.
            User gateWorker = findEmail(connection, DemoAccounts.GATE_WORKER_EMAIL);
            if (gateWorker == null) {
                insert(connection, DemoAccounts.gateWorker(), "GATE_WORKER");
            } else if (!gateWorker.role().equals("GATE_WORKER")) {
                throw new IllegalStateException("The demo Gate Worker email is already owned by a different role.");
            }
            return null;
        });
        dummyHash = Passwords.hash("invalid-user-placeholder");
    }

    private ApiRoute.Response auth(ApiRequest request) throws SQLException, IOException {
        if (request.path().equals("/api/v1/auth/register")) {
            request.requireMethod("POST");
            return ApiRoute.created(register(Registration.from(request.body()), request.correlationId()));
        }
        try (Connection connection = database.open()) {
            return switch (request.path()) {
                case "/api/v1/auth/login" -> {
                    request.requireMethod("POST");
                    yield ApiRoute.ok(login(connection, request.body(), request.correlationId()));
                }
                case "/api/v1/auth/me" -> {
                    request.requireMethod("GET");
                    var session = active(connection, request);
                    var profile = new HashMap<>(session.user().view());
                    profile.put("expiresAt", session.session().expiresAt().toString());
                    yield ApiRoute.ok(profile);
                }
                case "/api/v1/auth/logout" -> {
                    request.requireMethod("POST");
                    Tokens.Session session = tokens.verify(request.header("Authorization"));
                    Sql.update(connection, "DELETE FROM auth_session WHERE id=? AND user_id=?", session.id(), session.userId());
                    audit(connection, session.userId(), "LOGOUT", "OK", request.correlationId());
                    yield ApiRoute.ok(Map.of("signedOut", true));
                }
                default -> throw missing();
            };
        }
    }

    private Object register(Registration registration, String correlation) throws SQLException {
        if (DemoAccounts.reservedEmail(registration.email())) {
            throw new ApiException(409, "ACCOUNT_EXISTS", "That email is reserved for a demonstration account.");
        }
        try {
            return database.transaction(connection -> {
                User user = insert(connection, registration, "FAN");
                audit(connection, user.id(), "REGISTER", "OK", correlation);
                return user.view();
            });
        } catch (SQLException error) {
            if (Sql.duplicate(error)) {
                throw new ApiException(409, "ACCOUNT_EXISTS", "That email or synthetic identity is already registered.");
            }
            throw error;
        }
    }

    private Object login(Connection connection, JsonNode body, String correlation) throws SQLException {
        User user = findEmail(connection, Registration.email(body));
        boolean accepted = Passwords.matches(Registration.password(body), user == null ? dummyHash : user.passwordHash());
        if (!accepted || user == null || !user.canSignIn()) {
            audit(connection, user == null ? null : user.id(), "LOGIN", "DENIED", correlation);
            throw new ApiException(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
        }
        Tokens.Session session = Tokens.create(user.id(), user.role());
        Sql.update(connection, "DELETE FROM auth_session WHERE expires_at <= UTC_TIMESTAMP(6)");
        Sql.update(connection, "INSERT INTO auth_session VALUES (?, ?, ?)", session.id(), user.id(), session.expiresAt());
        audit(connection, user.id(), "LOGIN", "OK", correlation);
        return Map.of("token", tokens.sign(session), "expiresAt", session.expiresAt().toString(), "user", user.view());
    }

    private ActiveSession active(Connection connection, ApiRequest request) throws SQLException {
        Tokens.Session session = tokens.verify(request.header("Authorization"));
        User user = Sql.one(connection, """
                SELECT u.id, u.full_name, u.email, u.password_hash, u.role
                FROM auth_session s JOIN fan_user u ON u.id=s.user_id
                WHERE s.id=? AND u.id=? AND s.expires_at > UTC_TIMESTAMP(6)
                """, AccountService::readUser, session.id(), session.userId());
        if (user == null || !user.canSignIn() || !user.role().equals(session.role())) {
            throw Tokens.unauthenticated();
        }
        return new ActiveSession(user, session);
    }

    private ApiRoute.Response internal(ApiRequest request) throws IOException, SQLException {
        request.requireMethod("POST");
        InternalAccount.requireService(request);
        try (Connection connection = database.open()) {
            return switch (request.path()) {
                case "/internal/session" -> ApiRoute.ok(active(connection, request).user().holder());
                case "/internal/fan-by-email" -> {
                    User user = findEmail(connection, Registration.email(request.body()));
                    if (user == null || !user.role().equals("FAN")) {
                        throw new ApiException(404, "FRIEND_NOT_FOUND", "No registered fan was found for that email.");
                    }
                    audit(connection, user.id(), "FRIEND_LOOKUP", "OK", request.correlationId());
                    yield ApiRoute.ok(user.holder());
                }
                case "/internal/holders" -> ApiRoute.ok(Map.of("holders", holders(connection, request.body())));
                case "/internal/recipient" -> {
                    User user = findId(connection, uuid(Json.text(request.body(), "userId", 36)));
                    if (user == null || !user.role().equals("FAN")) {
                        throw missing();
                    }
                    audit(connection, user.id(), "TRANSACTIONAL_EMAIL_LOOKUP", "OK", request.correlationId());
                    yield ApiRoute.ok(Map.of("email", user.email(), "name", user.name()));
                }
                default -> throw missing();
            };
        }
    }

    private List<Map<String, Object>> holders(Connection connection, JsonNode body) throws SQLException {
        if (!body.path("holderIds").isArray()) {
            throw Json.invalid("Provide holderIds.");
        }
        List<Map<String, Object>> result = new ArrayList<>();
        for (JsonNode element : body.path("holderIds")) {
            User user = findId(connection, uuid(element.asText()));
            if (user == null || !user.role().equals("FAN")) {
                throw Json.invalid("Each holder must be a registered fan.");
            }
            result.add(user.holder());
        }
        return result;
    }

    private User insert(Connection connection, Registration registration, String role) throws SQLException {
        String id = UUID.randomUUID().toString();
        String hash = Passwords.hash(registration.password());
        Sql.update(connection, """
                INSERT INTO fan_user (id, full_name, email, phone, password_hash, role, identity_type, identity_hash)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, id, registration.name(), registration.email(), registration.phone(), hash, role, registration.type(),
                documents.fingerprint(registration));
        Sql.update(connection, "INSERT INTO account_identity (user_id, encrypted_number) VALUES (?, ?)",
                id, documents.encrypt(id, registration));
        return new User(id, registration.name(), registration.email(), hash, role);
    }

    private static User findEmail(Connection connection, String email) throws SQLException {
        return Sql.one(connection, "SELECT " + USER_FIELDS + " FROM fan_user WHERE email=?", AccountService::readUser, email);
    }

    private static User findId(Connection connection, String id) throws SQLException {
        return Sql.one(connection, "SELECT " + USER_FIELDS + " FROM fan_user WHERE id=?", AccountService::readUser, id);
    }

    private static User readUser(ResultSet row) throws SQLException {
        return new User(row.getString("id"), row.getString("full_name"), row.getString("email"),
                row.getString("password_hash"), row.getString("role"));
    }

    private static String uuid(String value) {
        try {
            if (value.length() == 36) {
                return UUID.fromString(value).toString();
            }
        } catch (IllegalArgumentException ignored) {}
        throw Json.invalid("Provide a valid user identifier.");
    }

    private static void audit(Connection connection, String actor, String action, String outcome, String correlation)
            throws SQLException {
        Sql.update(connection, "INSERT INTO account_audit (actor_id,action,outcome,correlation_id) VALUES (?,?,?,?)",
                actor, action, outcome, correlation);
    }

    private static ApiException missing() {
        return new ApiException(404, "NOT_FOUND", "Route or account not found.");
    }

    private record ActiveSession(User user, Tokens.Session session) {}

    private record User(String id, String name, String email, String passwordHash, String role) {
        boolean canSignIn() {
            return role.equals("FAN") || role.equals("ADMIN") || role.equals("GATE_WORKER");
        }

        Map<String, Object> holder() {
            return Map.of("id", id, "name", name, "role", role);
        }

        Map<String, Object> view() {
            return Map.of("id", id, "name", name, "email", email, "role", role);
        }
    }
}
