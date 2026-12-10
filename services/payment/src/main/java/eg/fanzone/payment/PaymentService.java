package eg.fanzone.payment;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.ApiRequest;
import eg.fanzone.platform.ApiRoute;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Outbox;
import eg.fanzone.platform.ServiceHttp;
import eg.fanzone.platform.ServiceRuntime;
import eg.fanzone.platform.Sql;

import java.io.IOException;
import java.math.BigDecimal;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class PaymentService {
    private static final String ROOT = "/api/v1/payments";
    private static final System.Logger LOG = System.getLogger(PaymentService.class.getName());
    private static final String ROW = """
            SELECT p.id,p.reservation_id,p.amount_egp,p.status,p.gateway_ref,p.updated_at,
                c.buyer_id,c.original_expires_at,c.correlation_id
            FROM payment p JOIN payment_context c ON c.payment_id=p.id WHERE p.id=?
            """;
    private final Database database;
    private final InternalAccount account = new InternalAccount();
    private final SimulatedGateway simulator = new SimulatedGateway();
    private final Gateway gateway = simulator;
    private final ServiceHttp callback = new ServiceHttp("http://127.0.0.1:8080");
    private byte[] signingKey;

    private PaymentService(Database database) {
        this.database = database;
    }

    public static void main(String[] args) throws Exception {
        Database database = Database.fromEnvironment();
        PaymentService service = new PaymentService(database);
        ServiceRuntime.start("payment", database, List.of("booking.compensation-requested"),
                Map.of(ROOT, service::route), Map.of(), broker -> {
                    database.migrate("/phase3.sql");
                    service.loadKey();
                    broker.consume("payment", service::compensate);
                    var jobs = Executors.newScheduledThreadPool(2, Thread.ofPlatform().name("payment-job-", 0)
                            .daemon().factory());
                    jobs.scheduleWithFixedDelay(service::recover, 1, 1, TimeUnit.SECONDS);
                    jobs.scheduleWithFixedDelay(() -> Outbox.publishPending(database, broker, "payment"), 0, 1, TimeUnit.SECONDS);
                });
    }

    private void loadKey() throws SQLException {
        try (Connection db = database.open()) {
            byte[] random = new byte[32];
            new SecureRandom().nextBytes(random);
            Sql.update(db, "INSERT INTO gateway_secret VALUES(1,?) ON DUPLICATE KEY UPDATE id=gateway_secret.id", random);
            signingKey = Sql.one(db, "SELECT signing_key FROM gateway_secret WHERE id=1", row -> row.getBytes(1));
        }
    }

    private ApiRoute.Response route(ApiRequest request) throws SQLException, IOException {
        if (request.path().equals(ROOT)) {
            request.requireMethod("POST");
            ServiceHttp.require(request, "PAYMENT_INTERNAL_TOKEN");
            return ApiRoute.ok(create(request));
        }
        if (request.path().equals(ROOT + "/webhook")) {
            request.requireMethod("POST");
            return ApiRoute.ok(webhook(request));
        }
        var user = account.viewer(request);
        if (request.path().equals(ROOT + "/gateway")) {
            if (!user.role().equals("ADMIN")) {
                throw forbidden();
            }
            request.requireMethod("GET", "POST");
            try (Connection db = database.open()) {
                if (request.method().equals("POST")) {
                    JsonNode value = request.body().path("available");
                    if (!value.isBoolean()) {
                        throw Json.invalid("Provide the gateway availability flag.");
                    }
                    Sql.update(db, """
                            UPDATE gateway_control SET available=?,changed_at=UTC_TIMESTAMP(6)
                            WHERE id=1 AND available<>?
                            """, value.booleanValue(), value.booleanValue());
                }
                return ApiRoute.ok(Sql.one(db, "SELECT available,changed_at FROM gateway_control WHERE id=1",
                        row -> Map.of("available", row.getBoolean(1), "changedAt", Sql.instant(row, "changed_at").toString())));
            }
        }
        if (!user.role().equals("FAN") || !request.path().startsWith(ROOT + "/")) {
            throw forbidden();
        }
        String[] path = request.path().substring(ROOT.length() + 1).split("/", -1);
        String id = Json.uuid(path[0]);
        if (path.length == 1) {
            request.requireMethod("GET");
            try (Connection db = database.open()) {
                Payment payment = find(db, id, false);
                requireOwner(payment, user.id());
                return ApiRoute.ok(view(db, payment));
            }
        }
        if (path.length != 2 || !path[1].equals("simulate")) {
            throw missing();
        }
        request.requireMethod("POST");
        String scenario = Json.text(request.body(), "scenario", 24);
        if (!List.of("SUCCEEDED", "FAILED", "PENDING", "REDELIVER").contains(scenario)) {
            throw Json.invalid("Choose a supported demo payment outcome.");
        }
        return ApiRoute.ok(database.transaction(db -> {
            Payment payment = find(db, id, true);
            requireOwner(payment, user.id());
            Instant now = Sql.now(db);
            simulator.simulate(db, id, scenario, payment.status(), now, payment.expires());
            if (scenario.equals("PENDING")) {
                apply(db, payment, "UNKNOWN", now);
            }
            return view(db, find(db, id, false));
        }));
    }

    private Object create(ApiRequest request) throws SQLException, IOException {
        JsonNode body = request.body();
        String id = Json.uuid(body, "paymentId");
        if (!id.equals(request.header("Idempotency-Key"))) {
            throw Json.invalid("The stable checkout Idempotency-Key is required.");
        }
        String reservation = Json.uuid(body, "reservationId");
        String buyer = Json.uuid(body, "buyerId");
        BigDecimal amount = amount(body);
        Instant expires = Json.instant(body, "expiresAt");
        return database.transaction(db -> {
            Instant now = Sql.now(db);
            try {
                Sql.update(db, """
                        INSERT INTO payment (id,reservation_id,amount_egp,status,gateway_ref,idempotency_key,created_at,updated_at)
                        VALUES (?,?,?,'PENDING',?,?,?,?)
                        """, id, reservation, amount, "demo-" + id, id, now, now);
                Sql.update(db, "INSERT INTO payment_context VALUES(?,?,?,?,?)", id, reservation, buyer, expires,
                        request.correlationId());
            } catch (SQLException error) {
                if (!Sql.duplicate(error)) {
                    throw error;
                }
                Payment existing = Sql.one(db, ROW + " FOR UPDATE", PaymentService::row, id);
                if (existing == null || !existing.reservation().equals(reservation) || !existing.buyer().equals(buyer) ||
                        existing.amount().compareTo(amount) != 0 || !existing.expires().equals(expires)) {
                    throw new ApiException(409, "IDEMPOTENCY_CONFLICT", "This checkout key belongs to a different payment.");
                }
                return view(db, existing);
            }
            Payment current = find(db, id, true);
            inspect(db, current, now);
            return view(db, find(db, id, false));
        });
    }

    private Object webhook(ApiRequest request) throws SQLException, IOException {
        JsonNode body = request.body();
        CallbackProof proof = new CallbackProof(Json.uuid(body, "deliveryId"), Json.uuid(body, "paymentId"),
                Json.text(body, "gatewayRef", 100), amount(body), Json.text(body, "outcome", 24));
        if (!ServiceHttp.sameSecret(proof.sign(signingKey), request.header("X-Gateway-Signature"))) {
            throw new ApiException(401, "INVALID_CALLBACK", "Gateway signature could not be verified.");
        }
        if (!List.of("SUCCEEDED", "FAILED").contains(proof.outcome())) {
            throw Json.invalid("Unknown gateway outcome.");
        }
        return database.transaction(db -> {
            Payment payment = find(db, proof.paymentId(), true);
            if (!payment.reference().equals(proof.gatewayRef()) || payment.amount().compareTo(proof.amountEgp()) != 0) {
                throw new ApiException(409, "CALLBACK_MISMATCH", "Reference and amount must match the payment.");
            }
            String received = Sql.one(db, "SELECT payment_id FROM gateway_receipt WHERE delivery_id=?",
                    row -> row.getString(1), proof.deliveryId());
            if (received != null) {
                if (!received.equals(payment.id())) {
                    throw new ApiException(409, "CALLBACK_MISMATCH", "The callback belongs to a different payment.");
                }
                Sql.update(db, "UPDATE gateway_receipt SET deliveries=deliveries+1 WHERE delivery_id=?", proof.deliveryId());
                return Map.of("accepted", true, "duplicate", true);
            }
            if (!simulator.verifies(db, payment.id(), proof.outcome())) {
                throw new ApiException(409, "CALLBACK_MISMATCH", "The reported outcome does not match the gateway ledger.");
            }
            Sql.update(db, "INSERT INTO gateway_receipt(delivery_id,payment_id) VALUES (?,?)", proof.deliveryId(), payment.id());
            if (pending(payment.status())) {
                apply(db, payment, proof.outcome(), Sql.now(db));
            }
            return Map.of("accepted", true, "duplicate", false);
        });
    }

    private void recover() {
        try (Connection db = database.open()) {
            if (gateway.available(db)) {
                sendCallbacks(db);
            }
            var ids = Sql.rows(db, """
                    SELECT id FROM payment WHERE status IN ('PENDING','UNKNOWN','REFUND_PENDING')
                    ORDER BY updated_at,id
                    """, row -> row.getString(1));
            for (String id : ids) {
                database.transaction(tx -> {
                    inspect(tx, find(tx, id, true), Sql.now(tx));
                    return null;
                });
            }
        } catch (SQLException | RuntimeException error) {
            LOG.log(System.Logger.Level.WARNING, "Payment reconciliation will retry.", error);
        }
    }

    private void sendCallbacks(Connection db) throws SQLException {
        var deliveries = Sql.rows(db, """
                SELECT d.delivery_id,d.payment_id,d.outcome,p.gateway_ref,p.amount_egp,c.correlation_id
                FROM gateway_delivery d JOIN payment p ON p.id=d.payment_id JOIN payment_context c ON c.payment_id=p.id
                WHERE d.delivered_at IS NULL ORDER BY d.send_at LIMIT 20
                """, row -> new Delivery(new CallbackProof(row.getString("delivery_id"), row.getString("payment_id"),
                row.getString("gateway_ref"), row.getBigDecimal("amount_egp"), row.getString("outcome")),
                row.getString("correlation_id")));
        for (Delivery delivery : deliveries) {
            try {
                callback.post(ROOT + "/webhook", delivery.proof(),
                        Map.of("X-Gateway-Signature", delivery.proof().sign(signingKey)), delivery.correlation());
                Sql.update(db, "UPDATE gateway_delivery SET delivered_at=UTC_TIMESTAMP(6) WHERE delivery_id=?",
                        delivery.proof().deliveryId());
            } catch (IOException | ApiException error) {
                LOG.log(System.Logger.Level.WARNING, "Gateway callback delivery will retry. Correlation {0}.", delivery.correlation());
            }
        }
    }

    private void inspect(Connection db, Payment payment, Instant now) throws SQLException {
        if (payment.status().equals("REFUND_PENDING")) {
            if (gateway.refund(db, payment.id())) {
                apply(db, payment, "REFUNDED", now);
            }
        } else if (pending(payment.status())) {
            String outcome = gateway.status(db, payment.id(), now);
            switch (outcome) {
                case "UNAVAILABLE", "PENDING" -> apply(db, payment, "UNKNOWN", now);
                case "SUCCEEDED", "FAILED" -> apply(db, payment, outcome, now);
                case "OPEN" -> apply(db, payment, payment.expires().isAfter(now) ? "PENDING" : "FAILED", now);
                default -> throw new IllegalStateException("Unexpected provider status " + outcome);
            }
        }
    }

    private void compensate(byte[] bytes) throws IOException, SQLException {
        var event = Outbox.read(bytes, "booking");
        if (!event.type().equals("PaymentCompensationRequested")) {
            throw new IOException("Unsupported payment command.");
        }
        String id = Json.uuid(event.payload(), "paymentId");
        String reservation = Json.uuid(event.payload(), "reservationId");
        BigDecimal amount = amount(event.payload());
        database.transaction(db -> {
            if (!Outbox.claim(db, event)) {
                return null;
            }
            Payment payment = find(db, id, true);
            if (!reservation.equals(payment.reservation()) || payment.amount().compareTo(amount) != 0 ||
                    !List.of("SUCCEEDED", "REFUND_PENDING", "REFUNDED").contains(payment.status())) {
                throw new IllegalArgumentException("Compensation does not match a captured payment.");
            }
            if (!payment.status().equals("REFUNDED")) {
                Instant now = Sql.now(db);
                apply(db, payment, gateway.refund(db, id) ? "REFUNDED" : "REFUND_PENDING", now);
            }
            return null;
        });
    }

    private static void apply(Connection db, Payment payment, String status, Instant now) throws SQLException {
        if (payment.status().equals(status)) {
            return;
        }
        Sql.update(db, "UPDATE payment SET status=?,updated_at=? WHERE id=?", status, now, payment.id());
        var payload = Map.of("paymentId", payment.id(), "reservationId", payment.reservation(),
                "amountEgp", payment.amount(), "gatewayRef", payment.reference());
        switch (status) {
            case "UNKNOWN" -> Outbox.write(db, "PaymentUncertain", "payment.uncertain", payment.correlation(), payload);
            case "SUCCEEDED" -> Outbox.write(db, "PaymentSucceeded", "payment.succeeded", payment.correlation(), payload);
            case "FAILED" -> Outbox.write(db, "PaymentFailed", "payment.failed", payment.correlation(), payload);
            case "REFUNDED" -> Outbox.write(db, "PaymentCompensated", "payment.compensated", payment.correlation(), payload);
            default -> { }
        }
    }

    private Object view(Connection db, Payment payment) throws SQLException {
        return Map.of("paymentId", payment.id(), "reservationId", payment.reservation(), "amountEgp", payment.amount(),
                "status", payment.status(), "gatewayAvailable", gateway.available(db), "updatedAt", payment.updated().toString(),
                "expiresAt", payment.expires().toString(), "gatewayRef", payment.reference());
    }

    private static Payment find(Connection db, String id, boolean lock) throws SQLException {
        Payment payment = Sql.one(db, ROW + (lock ? " FOR UPDATE" : ""), PaymentService::row, id);
        if (payment == null) {
            throw missing();
        }
        return payment;
    }

    private static Payment row(java.sql.ResultSet row) throws SQLException {
        return new Payment(row.getString("id"), row.getString("reservation_id"), row.getString("buyer_id"),
                row.getString("status"), row.getBigDecimal("amount_egp"), row.getString("gateway_ref"),
                Sql.instant(row, "original_expires_at"), Sql.instant(row, "updated_at"), row.getString("correlation_id"));
    }

    private static BigDecimal amount(JsonNode body) {
        if (!body.path("amountEgp").isNumber()) {
            throw Json.invalid("Provide the EGP payment amount.");
        }
        BigDecimal amount = body.path("amountEgp").decimalValue().stripTrailingZeros();
        if (amount.signum() < 0 || amount.scale() > 2 || amount.precision() - amount.scale() > 12) {
            throw Json.invalid("Provide a supported EGP payment amount.");
        }
        return amount.setScale(2);
    }

    private static boolean pending(String status) {
        return status.equals("PENDING") || status.equals("UNKNOWN");
    }

    private static void requireOwner(Payment payment, String buyer) {
        if (!payment.buyer().equals(buyer)) {
            throw forbidden();
        }
    }

    private static ApiException forbidden() {
        return new ApiException(403, "FORBIDDEN", "This account cannot access the payment.");
    }

    private static ApiException missing() {
        return new ApiException(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    }

    private record Payment(String id, String reservation, String buyer, String status, BigDecimal amount, String reference,
                           Instant expires, Instant updated, String correlation) {}
    private record Delivery(CallbackProof proof, String correlation) {}
}
