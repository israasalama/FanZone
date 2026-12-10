package eg.fanzone.payment;

import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.Sql;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

final class SimulatedGateway implements Gateway {
    @Override
    public boolean available(Connection db) throws SQLException {
        return Sql.one(db, "SELECT available FROM gateway_control WHERE id=1", row -> row.getBoolean(1));
    }

    @Override
    public String status(Connection db, String id, Instant now) throws SQLException {
        if (!available(db)) {
            return "UNAVAILABLE";
        }
        var session = Sql.one(db, "SELECT outcome,resolve_at FROM gateway_session WHERE payment_id=?",
                row -> new State(row.getString("outcome"), row.getObject("resolve_at") == null
                        ? null : Sql.instant(row, "resolve_at")), id);
        if (session == null) {
            Sql.update(db, "INSERT INTO gateway_session (payment_id,outcome) VALUES (?,'OPEN')", id);
            return "OPEN";
        }
        if (session.outcome().equals("PENDING") && !session.resolveAt().isAfter(now)) {
            Sql.update(db, "UPDATE gateway_session SET outcome='SUCCEEDED', resolve_at=NULL WHERE payment_id=?", id);
            // This path simulates a lost callback. Reconciliation reads the final provider result.
            return "SUCCEEDED";
        }
        return session.outcome();
    }

    void simulate(Connection db, String id, String scenario, String paymentStatus, Instant now, Instant expires)
            throws SQLException {
        String current = status(db, id, now);
        if (current.equals("UNAVAILABLE")) {
            throw new ApiException(503, "GATEWAY_UNAVAILABLE", "The demo gateway is unavailable. The app is checking the payment.");
        }
        if (scenario.equals("REDELIVER")) {
            if (Sql.update(db, "UPDATE gateway_delivery SET delivered_at=NULL WHERE payment_id=?", id) != 1) {
                throw new ApiException(409, "NO_CALLBACK", "This payment has no callback to replay yet.");
            }
            return;
        }
        if (!(paymentStatus.equals("PENDING") || paymentStatus.equals("UNKNOWN")) ||
                !(current.equals("OPEN") || current.equals("PENDING")) || !expires.isAfter(now)) {
            throw new ApiException(409, "PAYMENT_CLOSED", "This payment no longer accepts a demo outcome.");
        }
        Instant resolves = scenario.equals("PENDING") ? now.plus(8, ChronoUnit.SECONDS) : null;
        Sql.update(db, "UPDATE gateway_session SET outcome=?,resolve_at=? WHERE payment_id=?", scenario, resolves, id);
        if (!scenario.equals("PENDING")) {
            String delivery = UUID.nameUUIDFromBytes((id + ":" + scenario).getBytes(StandardCharsets.UTF_8)).toString();
            Sql.update(db, "INSERT INTO gateway_delivery (delivery_id,payment_id,outcome) VALUES (?,?,?)",
                    delivery, id, scenario);
        }
    }

    boolean verifies(Connection db, String id, String outcome) throws SQLException {
        String actual = Sql.one(db, "SELECT outcome FROM gateway_session WHERE payment_id=?", row -> row.getString(1), id);
        return outcome.equals(actual);
    }

    @Override
    public boolean refund(Connection db, String id) throws SQLException {
        if (!available(db)) {
            return false;
        }
        Sql.update(db, "UPDATE gateway_session SET outcome='REFUNDED' WHERE payment_id=? AND outcome='SUCCEEDED'", id);
        return verifies(db, id, "REFUNDED");
    }

    private record State(String outcome, Instant resolveAt) {}
}
