package eg.fanzone.booking;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.ApiRequest;
import eg.fanzone.platform.ApiRoute;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount;
import eg.fanzone.platform.InternalAccount.Viewer;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Outbox;
import eg.fanzone.platform.ServiceHttp;
import eg.fanzone.platform.ServiceRuntime;
import eg.fanzone.platform.Sql;

import java.io.IOException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class BookingService {
    private static final String API = "/api/v1/";
    private static final String MAIL_BOOKING = "/internal/email-booking";
    private final Database database;
    private final InternalAccount account = new InternalAccount();
    private final MatchCatalogue catalogue;
    private final Reservations reservations;
    private final BookingAdmin admin;
    private final PaymentLifecycle payments;

    private BookingService(Database database) {
        this.database = database;
        catalogue = new MatchCatalogue(database);
        reservations = new Reservations(database);
        admin = new BookingAdmin(database);
        payments = new PaymentLifecycle(database);
    }

    public static void main(String[] args) throws Exception {
        Database database = Database.fromEnvironment();
        BookingService booking = new BookingService(database);
        ServiceRuntime.start("booking", database, List.of("payment.succeeded", "payment.failed", "payment.uncertain",
                        "payment.compensated"),
                Map.of(API, booking::route, MAIL_BOOKING, booking::emailBooking), Map.of(), broker -> {
                    database.migrate("/phase3.sql");
                    database.migrate("/demo-fixtures.sql");
                    broker.consume("booking", booking.payments::receive);
                    var jobs = Executors.newScheduledThreadPool(3, Thread.ofPlatform().name("booking-job-", 0)
                            .daemon().factory());
                    jobs.scheduleWithFixedDelay(booking.reservations::expireDue, 0, 1, TimeUnit.SECONDS);
                    jobs.scheduleWithFixedDelay(booking.payments::expirePayments, 0, 1, TimeUnit.SECONDS);
                    jobs.scheduleWithFixedDelay(() -> Outbox.publishPending(database, broker, "booking"), 0, 1, TimeUnit.SECONDS);
                });
    }

    private ApiRoute.Response emailBooking(ApiRequest request) throws IOException, SQLException {
        if (!request.path().equals(MAIL_BOOKING)) throw BookingRules.missing("Route");
        request.requireMethod("POST");
        ServiceHttp.require(request, "BOOKING_MAIL_TOKEN");
        JsonNode body = request.body();
        String reservation = Json.uuid(body, "reservationId");
        String recipient = Json.uuid(body, "userId");
        try (Connection connection = database.open()) {
            var details = Sql.one(connection, """
                    SELECT CONCAT(m.home_team,' vs ',m.away_team) AS title, m.kickoff_at, s.name AS venue,
                        c.name AS category, r.total_amount_egp, r.quantity, i.unit_price_egp
                    FROM reservation r JOIN match_fixture m ON m.id=r.match_id
                    JOIN stadium s ON s.id=m.stadium_id JOIN ticket_category c ON c.id=r.category_id
                    LEFT JOIN reservation_item i ON i.reservation_id=r.id AND i.holder_id=?
                    WHERE r.id=? AND r.status='CONFIRMED' AND (r.buyer_id=? OR i.id IS NOT NULL)
                    """, row -> {
                var price = row.getBigDecimal("unit_price_egp");
                var data = Json.MAPPER.createObjectNode()
                        .put("match", row.getString("title")).put("venue", row.getString("venue"))
                        .put("kickoffAt", Sql.instant(row, "kickoff_at").toString()).put("category", row.getString("category"))
                        .put("totalAmountEgp", row.getBigDecimal("total_amount_egp")).put("quantity", row.getInt("quantity"));
                if (price != null) data.put("unitPriceEgp", price);
                return data;
            }, recipient, reservation, recipient);
            if (details == null) throw BookingRules.missing("Confirmed booking");
            return ApiRoute.ok(details);
        }
    }

    private ApiRoute.Response route(ApiRequest request) throws IOException, SQLException {
        String[] path = request.path().substring(API.length()).split("/", -1);
        return switch (path[0]) {
            case "matches" -> matches(request, path);
            case "reservations" -> reserve(request, path);
            case "friends" -> friend(request, path);
            case "authorizations" -> authorize(request, path);
            case "checkout" -> {
                exact(path, 1);
                request.requireMethod("POST");
                Viewer buyer = require(request, "FAN");
                JsonNode body = request.body();
                String id = uuid(body, "reservationId");
                yield ApiRoute.ok(body.path("validateOnly").asBoolean(false)
                        ? reservations.checkout(buyer, id, request.correlationId())
                        : payments.start(buyer, id, request.correlationId()));
            }
            case "admin" -> admin(request, path);
            default -> throw BookingRules.missing("Route");
        };
    }

    private ApiRoute.Response matches(ApiRequest request, String[] path) throws SQLException {
        request.requireMethod("GET");
        if (path.length == 1) {
            return ApiRoute.ok(Map.of("matches", catalogue.findPublished(null)));
        }
        exact(path, 2);
        List<MatchCatalogue.Match> results = catalogue.findPublished(BookingRules.id(path[1]));
        if (results.isEmpty()) {
            throw BookingRules.missing("Match");
        }
        return ApiRoute.ok(results.getFirst());
    }

    private ApiRoute.Response friend(ApiRequest request, String[] path) throws IOException, SQLException {
        exact(path, 2);
        if (!path[1].equals("lookup")) {
            throw BookingRules.missing("Route");
        }
        request.requireMethod("POST");
        Viewer viewer = require(request, "FAN");
        String email = Json.text(request.body(), "email", 254);
        JsonNode friend = account.call("/internal/fan-by-email", Map.of("email", email), null, request.correlationId());
        if (viewer.id().equals(friend.path("id").asText())) {
            throw Json.invalid("Your ticket is already included. Enter a friend's registered email.");
        }
        return ApiRoute.ok(friend);
    }

    private ApiRoute.Response reserve(ApiRequest request, String[] path) throws IOException, SQLException {
        Viewer buyer = require(request, "FAN");
        if (path.length == 2) {
            request.requireMethod("GET");
            return ApiRoute.ok(reservations.forBuyer(buyer, uuid(path[1])));
        }
        exact(path, 1);
        request.requireMethod("GET", "POST");
        if (request.method().equals("GET")) {
            return ApiRoute.ok(Map.of("reservations", reservations.forBuyer(buyer)));
        }
        JsonNode body = request.body();
        String category = BookingRules.id(Json.text(body, "categoryId", 40));
        JsonNode selected = body.path("holderIds");
        if (!selected.isArray() || selected.isEmpty()) {
            throw Json.invalid("Select at least one registered holder.");
        }
        Set<String> ids = new HashSet<>();
        for (JsonNode holder : selected) {
            if (!holder.isTextual() || !ids.add(uuid(holder.asText()))) {
                throw Json.invalid("Each holder may appear only once.");
            }
        }
        JsonNode holders = account.call("/internal/holders", Map.of("holderIds", ids), null, request.correlationId())
                .path("holders");
        return ApiRoute.created(reservations.reserve(buyer, category, holders, request.correlationId()));
    }

    private ApiRoute.Response authorize(ApiRequest request, String[] path) throws IOException, SQLException {
        Viewer viewer = require(request, "FAN");
        if (path.length == 3 && path[2].equals("decision")) {
            request.requireMethod("POST");
            return ApiRoute.ok(reservations.decide(viewer, uuid(path[1]), Json.text(request.body(), "decision", 16),
                    request.correlationId()));
        }
        exact(path, 1);
        request.requireMethod("GET", "POST");
        if (request.method().equals("GET")) {
            return ApiRoute.ok(Map.of("authorizations", reservations.inbox(viewer)));
        }
        JsonNode body = request.body();
        var decision = reservations.requestAuthorization(viewer, uuid(body, "reservationId"), uuid(body, "friendId"),
                request.correlationId());
        return decision.created() ? ApiRoute.created(decision) : ApiRoute.ok(decision);
    }

    private ApiRoute.Response admin(ApiRequest request, String[] path) throws IOException, SQLException {
        if (path.length < 2 || path.length > 3 ||
                !Set.of("stadiums", "matches", "categories").contains(path[1])) {
            throw BookingRules.missing("Route");
        }
        Viewer writer = require(request, "ADMIN");
        if (path.length == 2) {
            request.requireMethod("GET", "POST");
            if (request.method().equals("GET")) {
                return switch (path[1]) {
                    case "stadiums" -> ApiRoute.ok(Map.of("stadiums", admin.stadiums()));
                    case "matches" -> ApiRoute.ok(Map.of("matches", catalogue.findAll()));
                    default -> throw BookingRules.missing("Route");
                };
            }
            return ApiRoute.created(saveAdmin(request, path[1], null, writer.id()));
        }
        request.requireMethod("PUT");
        return ApiRoute.ok(saveAdmin(request, path[1], BookingRules.id(path[2]), writer.id()));
    }

    private Object saveAdmin(ApiRequest request, String entity, String id, String actor)
            throws IOException, SQLException {
        JsonNode body = request.body();
        String correlation = request.correlationId();
        return switch (entity) {
            case "stadiums" -> admin.saveStadium(id, body, actor, correlation);
            case "matches" -> admin.saveMatch(id, body, actor, correlation);
            case "categories" -> admin.saveCategory(id, body, actor, correlation);
            default -> throw BookingRules.missing("Route");
        };
    }

    private Viewer require(ApiRequest request, String role) throws SQLException {
        Viewer viewer = account.viewer(request);
        if (!viewer.role().equals(role)) {
            try (Connection connection = database.open()) {
                BookingRules.audit(connection, viewer.id(), "ROLE_" + role, null, "DENIED", request.correlationId());
            }
            throw BookingRules.forbidden();
        }
        return viewer;
    }

    private static void exact(String[] path, int parts) {
        if (path.length != parts) {
            throw BookingRules.missing("Route");
        }
    }

    private static String uuid(JsonNode body, String field) {
        return uuid(Json.text(body, field, 36));
    }

    private static String uuid(String value) {
        try {
            if (value.length() == 36) {
                return UUID.fromString(value).toString();
            }
        } catch (IllegalArgumentException ignored) {}
        throw Json.invalid("Provide a valid identifier.");
    }
}
