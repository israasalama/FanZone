package eg.fanzone.booking;

import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Sql;

import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

final class BookingRules {
    private BookingRules() {}

    static String id(String value) {
        if (!value.matches("[a-z0-9-]{1,40}")) {
            throw Json.invalid("Provide a valid record identifier.");
        }
        return value;
    }

    static String newId() {
        return UUID.randomUUID().toString();
    }

    static Instant now(Connection connection) throws SQLException {
        return Sql.one(connection, "SELECT UTC_TIMESTAMP(6) AS now_utc", row -> Sql.instant(row, "now_utc"));
    }

    static Instant deadline(Instant now) {
        return now.plus(10, ChronoUnit.MINUTES);
    }

    static void releaseSchedule(Instant published, Instant release, Instant kickoff) {
        if (published.isAfter(release) || !release.isBefore(kickoff)) {
            throw Json.invalid("Publication must be at or before release, and release must be before kickoff.");
        }
    }

    static ApiException missing(String entity) {
        return new ApiException(404, "NOT_FOUND", entity + " not found.");
    }

    static ApiException forbidden() {
        return new ApiException(403, "FORBIDDEN", "This account cannot perform that operation.");
    }

    static ApiException conflict(String code, String message) {
        return new ApiException(409, code, message);
    }

    static void audit(Connection connection, String actor, String action, String resource, String outcome,
                      String correlation) throws SQLException {
        Sql.update(connection, """
                INSERT INTO booking_audit (actor_id, action, resource_id, outcome, correlation_id)
                VALUES (?,?,?,?,?)
                """, actor, action, resource, outcome, correlation);
    }
}
