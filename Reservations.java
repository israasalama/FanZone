package eg.fanzone.booking;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount.Viewer;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Outbox;
import eg.fanzone.platform.Sql;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

final class Reservations {
    private static final System.Logger LOG = System.getLogger(Reservations.class.getName());
    private static final String HOLD_QUERY = """
            SELECT id,buyer_id,buyer_name,match_id,category_id,quantity,total_amount_egp,status,expires_at
            FROM reservation WHERE id=?
            """;
    private static final String AUTHORIZATION_QUERY = """
            SELECT a.id,a.friend_id,a.status,r.id AS reservation_id,r.buyer_name,r.expires_at,r.status AS hold_status,
                m.home_team,m.away_team,c.name AS category_name,i.unit_price_egp
            FROM authorization a JOIN reservation_item i ON i.id=a.reservation_item_id
            JOIN reservation r ON r.id=i.reservation_id JOIN match_fixture m ON m.id=r.match_id
            JOIN ticket_category c ON c.id=r.category_id
            """;
    private final Database database;

    Reservations(Database database) {
        this.database = database;
    }

    View reserve(Viewer buyer, String categoryId, JsonNode holders, String correlation) throws SQLException {
        List<Holder> participants = new ArrayList<>();
        for (JsonNode holder : holders) {
            participants.add(new Holder(holder.path("id").asText(), holder.path("name").asText()));
        }
        participants.sort(Comparator.comparing(Holder::id));

        return database.transaction(connection -> {
            String matchId = Sql.one(connection, "SELECT match_id FROM ticket_category WHERE id=?",
                    row -> row.getString(1), categoryId);
            if (matchId == null) {
                throw BookingRules.missing("Ticket category");
            }
            // Shared match locks allow different categories to book concurrently while schedule edits wait.
            var sales = Sql.one(connection, """
                    SELECT published_at,release_at,kickoff_at FROM match_fixture WHERE id=? FOR SHARE
                    """, row -> new Sales(Sql.instant(row, "published_at"), Sql.instant(row, "release_at"),
                    Sql.instant(row, "kickoff_at")), matchId);
            if (!sales.open(BookingRules.now(connection))) {
                throw BookingRules.conflict("SALES_CLOSED", "Ticket sales are closed for this match.");
            }
            int quantity = participants.size();
            if (Sql.update(connection, """
                    UPDATE ticket_category SET remaining=remaining-? WHERE id=? AND remaining>=?
                    """, quantity, categoryId, quantity) != 1) {
                throw BookingRules.conflict("SOLD_OUT", "This category has too few tickets available.");
            }
            Instant now = BookingRules.now(connection);
            if (!sales.open(now)) {
                throw BookingRules.conflict("SALES_CLOSED", "Ticket sales are closed for this match.");
            }
            BigDecimal price = Sql.one(connection, "SELECT price_egp FROM ticket_category WHERE id=?",
                    row -> row.getBigDecimal(1), categoryId);
            String id = BookingRules.newId();
            Instant expires = BookingRules.deadline(now);
            Sql.update(connection, """
                    INSERT INTO reservation (id,buyer_id,buyer_name,match_id,category_id,quantity,total_amount_egp,
                        status,created_at,expires_at) VALUES (?,?,?,?,?,?,?,'HELD',?,?)
                    """, id, buyer.id(), buyer.name(), matchId, categoryId, quantity,
                    price.multiply(BigDecimal.valueOf(quantity)), now, expires);
            for (Holder participant : participants) {
                String itemId = BookingRules.newId();
                Sql.update(connection, """
                        INSERT INTO reservation_item (id,reservation_id,holder_id,holder_name,unit_price_egp)
                        VALUES (?,?,?,?,?)
                        """, itemId, id, participant.id(), participant.name(), price);
                try {
                    Sql.update(connection, """
                            INSERT INTO holder_allocation (match_id,holder_id,reservation_id,reservation_item_id)
                            VALUES (?,?,?,?)
                            """, matchId, participant.id(), id, itemId);
                } catch (SQLException error) {
                    if (Sql.duplicate(error)) {
                        throw BookingRules.conflict("HOLDER_ALREADY_ALLOCATED",
                                "A selected holder already has a ticket or an active hold for this match.");
                    }
                    throw error;
                }
            }
            BookingRules.audit(connection, buyer.id(), "RESERVATION_HELD", id, "OK", correlation);
            return view(connection, hold(connection, id, false), now);
        });
    }

    List<View> forBuyer(Viewer buyer) throws SQLException {
        try (Connection connection = database.open()) {
            Instant now = BookingRules.now(connection);
            List<Hold> holds = Sql.rows(connection, """
                    SELECT id,buyer_id,buyer_name,match_id,category_id,quantity,total_amount_egp,status,expires_at
                    FROM reservation WHERE buyer_id=? ORDER BY created_at DESC,id DESC LIMIT 100
                    """, Reservations::readHold, buyer.id());
            List<View> result = new ArrayList<>();
            for (Hold hold : holds) {
                result.add(view(connection, hold, now));
            }
            return result;
        }
    }

    View forBuyer(Viewer buyer, String id) throws SQLException {
        try (Connection connection = database.open()) {
            Hold hold = hold(connection, id, false);
            requireBuyer(hold, buyer);
            return view(connection, hold, BookingRules.now(connection));
        }
    }

    Map<String, Object> checkout(Viewer buyer, String id, String correlation) throws SQLException {
        return database.transaction(connection -> {
            Hold hold = hold(connection, id, true);
            requireBuyer(hold, buyer);
            Instant now = BookingRules.now(connection);
            requireActive(hold, now);
            requireApprovals(connection, hold, now);
            BookingRules.audit(connection, buyer.id(), "CHECKOUT_VALIDATED", id, "OK", correlation);
            return Map.of("reservationId", id, "eligible", true, "totalAmountEgp", hold.total(),
                    "expiresAt", hold.expiresAt().toString(), "status", "CHECKOUT_VALIDATED");
        });
    }

    Decision requestAuthorization(Viewer buyer, String reservationId, String friendId, String correlation)
            throws SQLException {
        return database.transaction(connection -> {
            Hold hold = hold(connection, reservationId, true);
            requireBuyer(hold, buyer);
            Instant now = BookingRules.now(connection);
            requireActive(hold, now);
            if (buyer.id().equals(friendId)) {
                throw Json.invalid("Your own ticket does not require authorization.");
            }
            ItemLink item = Sql.one(connection, """
                    SELECT i.id,a.id AS authorization_id,a.status FROM reservation_item i
                    LEFT JOIN authorization a ON a.reservation_item_id=i.id
                    WHERE i.reservation_id=? AND i.holder_id=?
                    """, row -> new ItemLink(row.getString("id"), row.getString("authorization_id"),
                    row.getString("status")), reservationId, friendId);
            if (item == null) {
                throw BookingRules.missing("Friend on this reservation");
            }
            if (item.authorizationId() != null) {
                return new Decision(item.authorizationId(), item.status(), false);
            }
            String id = BookingRules.newId();
            Sql.update(connection, """
                    INSERT INTO authorization (id,reservation_item_id,friend_id,status,requested_at)
                    VALUES (?,?,?,'PENDING',?)
                    """, id, item.id(), friendId, now);
            Outbox.write(connection, "AuthorizationRequested", "booking.authorization-requested", correlation,
                    Map.of("authorizationId", id, "reservationId", reservationId, "recipientId", friendId));
            BookingRules.audit(connection, buyer.id(), "AUTHORIZATION_REQUESTED", id, "OK", correlation);
            return new Decision(id, "PENDING", true);
        });
    }

    List<AuthorizationView> inbox(Viewer friend) throws SQLException {
        try (Connection connection = database.open()) {
            Instant now = BookingRules.now(connection);
            return Sql.rows(connection, AUTHORIZATION_QUERY + " WHERE a.friend_id=? ORDER BY requested_at DESC LIMIT 100",
                    row -> readAuthorization(row, now), friend.id());
        }
    }

    Decision decide(Viewer friend, String id, String decision, String correlation) throws SQLException {
        if (!List.of("APPROVED", "REJECTED").contains(decision)) {
            throw Json.invalid("Use APPROVED or REJECTED for the decision.");
        }
        return database.transaction(connection -> {
            Access access = Sql.one(connection, """
                    SELECT a.friend_id,i.reservation_id FROM authorization a
                    JOIN reservation_item i ON i.id=a.reservation_item_id WHERE a.id=?
                    """, row -> new Access(row.getString("friend_id"), row.getString("reservation_id")), id);
            if (access == null) {
                throw BookingRules.missing("Authorization");
            }
            if (!friend.id().equals(access.friendId())) {
                throw BookingRules.forbidden();
            }
            Hold hold = hold(connection, access.reservationId(), true);
            Instant now = BookingRules.now(connection);
            requireActive(hold, now);
            int changed = Sql.update(connection, """
                    UPDATE authorization SET status=?,decided_at=? WHERE id=? AND friend_id=? AND status='PENDING'
                    """, decision, now, id, friend.id());
            if (changed == 0) {
                String current = Sql.one(connection, "SELECT status FROM authorization WHERE id=?",
                        row -> row.getString(1), id);
                if (!decision.equals(current)) {
                    throw BookingRules.conflict("ALREADY_DECIDED", "This request already has a decision.");
                }
                return new Decision(id, current, false);
            }
            Outbox.write(connection, "AuthorizationDecided", "booking.authorization-decided", correlation,
                    Map.of("authorizationId", id, "reservationId", hold.id(), "recipientId", hold.buyerId(),
                            "decision", decision));
            BookingRules.audit(connection, friend.id(), "AUTHORIZATION_" + decision, id, "OK", correlation);
            return new Decision(id, decision, false);
        });
    }

    void expireDue() {
        try (Connection connection = database.open()) {
            List<String> due = Sql.rows(connection, """
                    SELECT id FROM reservation WHERE status='HELD' AND expires_at<=UTC_TIMESTAMP(6)
                    ORDER BY expires_at,id LIMIT 100
                    """, row -> row.getString(1));
            for (String id : due) {
                database.transaction(transaction -> {
                    Hold hold = hold(transaction, id, true);
                    if (hold.status().equals("HELD") && !hold.expiresAt().isAfter(BookingRules.now(transaction))) {
                        release(transaction, hold, "EXPIRED", "expiry-job");
                    }
                    return null;
                });
            }
        } catch (SQLException | RuntimeException error) {
            LOG.log(System.Logger.Level.WARNING, "A hold expiry sweep will retry.", error);
        }
    }

    static void release(Connection connection, Hold hold, String status, String correlation) throws SQLException {
        Sql.update(connection, "UPDATE ticket_category SET remaining=remaining+? WHERE id=?",
                hold.quantity(), hold.categoryId());
        Sql.update(connection, "DELETE FROM holder_allocation WHERE reservation_id=?", hold.id());
        Sql.update(connection, "UPDATE reservation SET status=? WHERE id=?", status, hold.id());
        BookingRules.audit(connection, null, "RESERVATION_" + status, hold.id(), "OK", correlation);
    }

    static void requireApprovals(Connection connection, Hold hold, Instant now) throws SQLException {
        View view = view(connection, hold, now);
        if (view.items().stream().anyMatch(item -> item.authorizationStatus().equals("REJECTED"))) {
            throw BookingRules.conflict("AUTHORIZATION_REJECTED", "A friend rejected this purchase request.");
        }
        if (view.pendingAuthorizations() > 0) {
            throw BookingRules.conflict("AUTHORIZATION_REQUIRED", "Every friend must approve before checkout.");
        }
    }

    static Hold hold(Connection connection, String id, boolean lock) throws SQLException {
        Hold hold = Sql.one(connection, HOLD_QUERY + (lock ? " FOR UPDATE" : ""), Reservations::readHold, id);
        if (hold == null) {
            throw BookingRules.missing("Reservation");
        }
        return hold;
    }

    private static Hold readHold(ResultSet row) throws SQLException {
        return new Hold(row.getString("id"), row.getString("buyer_id"), row.getString("buyer_name"),
                row.getString("match_id"), row.getString("category_id"), row.getInt("quantity"),
                row.getBigDecimal("total_amount_egp"), row.getString("status"), Sql.instant(row, "expires_at"));
    }

    private static View view(Connection connection, Hold hold, Instant now) throws SQLException {
        String caption = Sql.one(connection, """
                SELECT CONCAT(m.home_team,' vs ',m.away_team,' · ',c.name)
                FROM match_fixture m JOIN ticket_category c ON c.match_id=m.id WHERE m.id=? AND c.id=?
                """, row -> row.getString(1), hold.matchId(), hold.categoryId());
        List<Item> items = Sql.rows(connection, """
                SELECT i.holder_id,i.holder_name,i.unit_price_egp,a.id AS authorization_id,a.status
                FROM reservation_item i LEFT JOIN authorization a ON a.reservation_item_id=i.id
                WHERE i.reservation_id=? ORDER BY (i.holder_id=?) DESC,i.holder_name,i.holder_id
                """, row -> {
            String holder = row.getString("holder_id");
            String status = row.getString("status");
            if (hold.buyerId().equals(holder)) {
                status = "SELF";
            } else if (status == null) {
                status = "NOT_REQUESTED";
            }
            return new Item(holder, row.getString("holder_name"), row.getBigDecimal("unit_price_egp"),
                    row.getString("authorization_id"), status);
        }, hold.id(), hold.buyerId());
        int pending = (int) items.stream().filter(item -> !List.of("SELF", "APPROVED").contains(item.authorizationStatus())).count();
        String payment = Sql.one(connection, "SELECT payment_id FROM checkout_attempt WHERE reservation_id=?",
                row -> row.getString(1), hold.id());
        return new View(hold.id(), hold.matchId(), hold.categoryId(), caption, effective(hold.status(), hold.expiresAt(), now),
                hold.total(), now.toString(), hold.expiresAt().toString(), pending, items, payment);
    }

    private static AuthorizationView readAuthorization(ResultSet row, Instant now) throws SQLException {
        Instant expires = Sql.instant(row, "expires_at");
        return new AuthorizationView(row.getString("id"), row.getString("reservation_id"), row.getString("buyer_name"),
                row.getString("home_team") + " vs " + row.getString("away_team"), row.getString("category_name"),
                row.getBigDecimal("unit_price_egp"), row.getString("status"),
                effective(row.getString("hold_status"), expires, now), expires.toString());
    }

    private static String effective(String status, Instant expires, Instant now) {
        return status.equals("HELD") && !expires.isAfter(now) ? "EXPIRED" : status;
    }

    static void requireBuyer(Hold hold, Viewer buyer) {
        if (!hold.buyerId().equals(buyer.id())) {
            throw BookingRules.forbidden();
        }
    }

    static void requireActive(Hold hold, Instant now) {
        if (!effective(hold.status(), hold.expiresAt(), now).equals("HELD")) {
            throw new ApiException(410, "HOLD_EXPIRED", "This ten-minute reservation hold has expired.");
        }
    }

    record View(String reservationId, String matchId, String categoryId, String matchAndCategory, String status,
                BigDecimal totalAmountEgp, String serverTime, String expiresAt, int pendingAuthorizations, List<Item> items,
                String paymentId) {}
    record Item(String holderId, String holderName, BigDecimal priceEgp, String authorizationId, String authorizationStatus) {}
    record AuthorizationView(String id, String reservationId, String buyerName, String match, String category,
                             BigDecimal priceEgp, String status, String holdStatus, String expiresAt) {}
    record Decision(String id, String status, boolean created) {}
    private record Holder(String id, String name) {}
    record Hold(String id, String buyerId, String buyerName, String matchId, String categoryId, int quantity,
                BigDecimal total, String status, Instant expiresAt) {}
    private record ItemLink(String id, String authorizationId, String status) {}
    private record Access(String friendId, String reservationId) {}
    private record Sales(Instant published, Instant release, Instant kickoff) {
        boolean open(Instant now) {
            return !now.isBefore(published) && !now.isBefore(release) && now.isBefore(kickoff);
        }
    }
}
