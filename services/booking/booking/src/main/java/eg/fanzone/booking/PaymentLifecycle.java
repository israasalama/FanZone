package eg.fanzone.booking;

import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount.Viewer;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Outbox;
import eg.fanzone.platform.ServiceHttp;
import eg.fanzone.platform.Sql;

import java.io.IOException;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Map;

final class PaymentLifecycle {
    private static final System.Logger LOG = System.getLogger(PaymentLifecycle.class.getName());
    private final Database database;
    private final ServiceHttp payment = new ServiceHttp(System.getenv().getOrDefault("PAYMENT_URL", "http://payment:8080"));

    PaymentLifecycle(Database database) {
        this.database = database;
    }

    Object start(Viewer buyer, String reservation, String correlation) throws SQLException {
        var checkout = database.transaction(connection -> {
            var hold = Reservations.hold(connection, reservation, true);
            Reservations.requireBuyer(hold, buyer);
            Instant now = Sql.now(connection);
            if (inFlight(hold.status())) {
                Attempt existing = attempt(connection, reservation);
                if (!cap(existing).isAfter(now)) {
                    throw expired();
                }
                return new Checkout(hold, existing);
            }
            if (!hold.status().equals("HELD") && !hold.status().equals("EXPIRED")) {
                throw BookingRules.conflict("CHECKOUT_CLOSED", "This reservation cannot start another payment.");
            }
            Reservations.requireActive(hold, now);
            Reservations.requireApprovals(connection, hold, now);
            var attempt = new Attempt(BookingRules.newId(), hold.expiresAt());
            Sql.update(connection, "INSERT INTO checkout_attempt VALUES (?,?,?)", reservation, attempt.id(), attempt.original());
            setStatus(connection, reservation, "PAYMENT_PENDING");
            BookingRules.audit(connection, buyer.id(), "CHECKOUT_STARTED", reservation, "OK", correlation);
            return new Checkout(hold, attempt);
        });
        var attempt = checkout.attempt();
        try {
            var session = payment.post("/api/v1/payments", Map.of(
                    "paymentId", attempt.id(), "reservationId", reservation, "buyerId", buyer.id(),
                    "amountEgp", checkout.hold().total(), "expiresAt", attempt.original().toString()),
                    Map.of("X-Service-Token", Database.required("PAYMENT_INTERNAL_TOKEN"),
                            "Idempotency-Key", attempt.id()), correlation);
            return Map.of("eligible", true, "reservationId", reservation, "paymentId", attempt.id(),
                    "status", session.path("status").asText(), "totalAmountEgp", checkout.hold().total(),
                    "paymentUrl", "/payment.html?id=" + attempt.id(), "expiresAt", checkout.hold().expiresAt().toString());
        } catch (IOException error) {
            throw new ApiException(503, "PAYMENT_UNAVAILABLE", "Payment setup is unavailable. Retry this reservation to resume it.");
        }
    }

    void receive(byte[] body) throws IOException, SQLException {
        var event = Outbox.read(body, "payment");
        String reservationId = Json.uuid(event.payload(), "reservationId");
        String paymentId = Json.uuid(event.payload(), "paymentId");
        var amountField = event.payload().path("amountEgp");
        if (!amountField.isNumber()) {
            throw new IOException("Payment event is missing its EGP amount.");
        }
        BigDecimal amount = amountField.decimalValue();
        database.transaction(connection -> {
            if (!Outbox.claim(connection, event)) {
                return null;
            }
            var hold = Reservations.hold(connection, reservationId, true);
            var attempt = attempt(connection, reservationId);
            if (attempt == null || !paymentId.equals(attempt.id()) || amount.compareTo(hold.total()) != 0) {
                throw new IllegalArgumentException("Payment event does not match the checkout attempt.");
            }
            Instant now = Sql.now(connection);
            switch (event.type()) {
                case "PaymentUncertain" -> {
                    if (hold.status().equals("PAYMENT_PENDING") && cap(attempt).isAfter(now)) {
                        extend(connection, hold, attempt, event.correlation());
                    }
                }
                case "PaymentFailed" -> {
                    if (inFlight(hold.status())) {
                        Reservations.release(connection, hold, "PAYMENT_FAILED", event.correlation());
                    }
                }
                case "PaymentSucceeded" -> succeed(connection, event, hold, attempt, now);
                case "PaymentCompensated" -> {
                    if (hold.status().equals("REFUND_PENDING")) {
                        setStatus(connection, hold.id(), "REFUNDED");
                        BookingRules.audit(connection, hold.buyerId(), "LATE_PAYMENT_REFUNDED", hold.id(), "OK", event.correlation());
                    }
                }
                default -> throw new IllegalArgumentException("Unsupported payment event.");
            }
            return null;
        });
    }

    private static void succeed(Connection connection, Outbox.Event event, Reservations.Hold hold,
                                Attempt attempt, Instant now) throws SQLException {
        if (hold.status().equals("CONFIRMED") || hold.status().equals("REFUNDED") || hold.status().equals("REFUND_PENDING")) {
            return;
        }
        if (inFlight(hold.status()) && cap(attempt).isAfter(now)) {
            int allocations = Sql.one(connection, "SELECT COUNT(*) FROM holder_allocation WHERE reservation_id=?",
                    row -> row.getInt(1), hold.id());
            if (allocations != hold.quantity()) {
                throw new IllegalStateException("Reservation allocation count is inconsistent.");
            }
            Reservations.requireApprovals(connection, hold, now);
            publishConfirmation(connection, hold, attempt, event.correlation());
            setStatus(connection, hold.id(), "CONFIRMED");
            BookingRules.audit(connection, hold.buyerId(), "RESERVATION_CONFIRMED", hold.id(), "OK", event.correlation());
            return;
        }
        if (inFlight(hold.status())) {
            Reservations.release(connection, hold, "EXPIRED", event.correlation());
        } else if (!hold.status().equals("EXPIRED") && !hold.status().equals("PAYMENT_FAILED")) {
            throw new IllegalStateException("Payment success arrived for an unrecognized reservation state.");
        }
        setStatus(connection, hold.id(), "REFUND_PENDING");
        Outbox.write(connection, "PaymentCompensationRequested", "booking.compensation-requested", event.correlation(),
                Map.of("paymentId", attempt.id(), "reservationId", hold.id(), "amountEgp", hold.total()));
        BookingRules.audit(connection, hold.buyerId(), "LATE_PAYMENT_REFUND_REQUESTED", hold.id(), "OK", event.correlation());
    }

    private static void publishConfirmation(Connection connection, Reservations.Hold hold, Attempt attempt, String correlation)
            throws SQLException {
        var match = Sql.one(connection, """
                SELECT CONCAT(m.home_team,' vs ',m.away_team) AS title,m.kickoff_at,s.name AS venue,c.name AS category
                FROM match_fixture m JOIN stadium s ON s.id=m.stadium_id JOIN ticket_category c ON c.match_id=m.id
                WHERE m.id=? AND c.id=?
                """, row -> Map.of("title", row.getString("title"), "venue", row.getString("venue"),
                "category", row.getString("category"), "kickoffAt", Sql.instant(row, "kickoff_at").toString()),
                hold.matchId(), hold.categoryId());
        var items = Sql.rows(connection, "SELECT id,holder_id FROM reservation_item WHERE reservation_id=? ORDER BY id",
                row -> Map.of("reservationItemId", row.getString("id"), "holderId", row.getString("holder_id")), hold.id());
        Outbox.write(connection, "BookingConfirmed", "booking.confirmed", correlation,
                Map.of("reservationId", hold.id(), "paymentId", attempt.id(), "matchId", hold.matchId(), "buyerId", hold.buyerId(),
                        "match", match, "items", items));
    }

    void expirePayments() {
        try (Connection connection = database.open()) {
            var due = Sql.rows(connection, """
                    SELECT id FROM reservation WHERE status IN ('PAYMENT_PENDING','PAYMENT_UNKNOWN')
                    AND expires_at<=UTC_TIMESTAMP(6) ORDER BY expires_at LIMIT 100
                    """, row -> row.getString(1));
            for (String id : due) {
                database.transaction(transaction -> {
                    var hold = Reservations.hold(transaction, id, true);
                    var now = Sql.now(transaction);
                    if (inFlight(hold.status()) && !hold.expiresAt().isAfter(now)) {
                        var attempt = attempt(transaction, id);
                        if (cap(attempt).isAfter(now)) {
                            extend(transaction, hold, attempt, "payment-expiry");
                        } else {
                            Reservations.release(transaction, hold, "EXPIRED", "payment-expiry");
                        }
                    }
                    return null;
                });
            }
        } catch (SQLException | RuntimeException error) {
            LOG.log(System.Logger.Level.WARNING, "Payment expiry sweep will retry.", error);
        }
    }

    private static void extend(Connection connection, Reservations.Hold hold, Attempt attempt, String correlation)
            throws SQLException {
        Sql.update(connection, "UPDATE reservation SET status='PAYMENT_UNKNOWN',expires_at=? WHERE id=?", cap(attempt), hold.id());
        BookingRules.audit(connection, hold.buyerId(), "PAYMENT_HOLD_EXTENDED", hold.id(), "OK", correlation);
    }

    private static void setStatus(Connection connection, String id, String status) throws SQLException {
        Sql.update(connection, "UPDATE reservation SET status=? WHERE id=?", status, id);
    }

    private static Attempt attempt(Connection connection, String id) throws SQLException {
        return Sql.one(connection, "SELECT payment_id,original_expires_at FROM checkout_attempt WHERE reservation_id=?",
                row -> new Attempt(row.getString("payment_id"), Sql.instant(row, "original_expires_at")), id);
    }

    private static boolean inFlight(String status) {
        return status.equals("PAYMENT_PENDING") || status.equals("PAYMENT_UNKNOWN");
    }

    private static Instant cap(Attempt attempt) {
        return attempt.original().plus(15, ChronoUnit.MINUTES);
    }

    private static ApiException expired() {
        return new ApiException(410, "HOLD_EXPIRED", "The reservation's payment hold has expired.");
    }

    private record Attempt(String id, Instant original) {}
    private record Checkout(Reservations.Hold hold, Attempt attempt) {}
}
