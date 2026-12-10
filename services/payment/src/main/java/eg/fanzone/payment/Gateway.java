package eg.fanzone.payment;

import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;

interface Gateway {
    boolean available(Connection db) throws SQLException;

    String status(Connection db, String paymentId, Instant now) throws SQLException;

    boolean refund(Connection db, String paymentId) throws SQLException;
}
