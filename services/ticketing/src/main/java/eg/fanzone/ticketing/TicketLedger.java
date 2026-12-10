package eg.fanzone.ticketing;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Outbox;
import eg.fanzone.platform.Sql;

import java.io.IOException;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

final class TicketLedger {
    private static final String TICKETS = """
            SELECT t.id,t.holder_id,t.match_id,t.qr_signature,t.status,t.issued_at,
              d.reservation_id,d.match_title,d.venue,d.category,d.kickoff_at
            FROM ticket t JOIN ticket_detail d ON d.ticket_id=t.id
            """;

    private final Database database;
    private final TicketSignature signature;

    TicketLedger(Database database, TicketSignature signature) {
        this.database = database;
        this.signature = signature;
    }

    void issue(byte[] body) throws IOException, SQLException {
        var event = Outbox.read(body, "booking");
        if (!event.type().equals("BookingConfirmed")) {
            throw new IOException("Expected BookingConfirmed.");
        }
        var payload = event.payload();
        String reservation = Json.uuid(payload, "reservationId");
        String payment = Json.uuid(payload, "paymentId");
        String fixture = Json.text(payload, "matchId", 40);
        JsonNode match = payload.path("match");
        String title = Json.text(match, "title", 230);
        String venue = Json.text(match, "venue", 100);
        String category = Json.text(match, "category", 100);
        Instant kickoff = Json.instant(match, "kickoffAt");
        if (!fixture.matches("[a-z0-9-]{1,40}") || !payload.path("items").isArray() || payload.path("items").isEmpty()) {
            throw new IOException("Invalid confirmed reservation items.");
        }
        database.transaction(db -> {
            if (!Outbox.claim(db, event)) {
                return null;
            }
            Instant now = Sql.now(db);
            for (JsonNode item : payload.path("items")) {
                String existing = Json.uuid(item, "reservationItemId");
                String holder = Json.uuid(item, "holderId");
                String id = UUID.randomUUID().toString();
                try {
                    Sql.update(db, """
                            INSERT INTO ticket (id,reservation_item_id,holder_id,match_id,qr_signature,status,issued_at)
                            VALUES (?,?,?,?,?,'VALID',?)
                            """, id, existing, holder, fixture, signature.sign(id, fixture), now);
                } catch (SQLException error) {
                    if (Sql.duplicate(error)) {
                        continue;
                    }
                    throw error;
                }
                Sql.update(db, """
                        INSERT INTO ticket_detail (ticket_id,reservation_id,payment_id,match_title,venue,category,kickoff_at)
                        VALUES (?,?,?,?,?,?,?)
                        """, id, reservation, payment, title, venue, category, kickoff);
                Outbox.write(db, "TicketIssued", "ticketing.issued", event.correlation(),
                        Map.of("ticketId", id, "reservationId", reservation, "recipientId", holder));
            }
            return null;
        });
    }

    List<Ticket> forHolder(String holder) throws SQLException {
        try (var db = database.open()) {
            return Sql.rows(db, TICKETS + " WHERE t.holder_id=? ORDER BY t.issued_at DESC,t.id", TicketLedger::read, holder);
        }
    }

    Ticket ticket(String id, String holder) throws SQLException {
        try (var db = database.open()) {
            Ticket ticket = Sql.one(db, TICKETS + " WHERE t.id=?", TicketLedger::read, id);
            if (ticket == null || (holder != null && !ticket.holderId().equals(holder))) {
                throw new ApiException(404, "TICKET_NOT_FOUND", "Ticket not found for this account.");
            }
            return ticket;
        }
    }

    private static Ticket read(ResultSet row) throws SQLException {
        String id = row.getString("id");
        String match = row.getString("match_id");
        return new Ticket(id, row.getString("holder_id"), row.getString("reservation_id"), match,
                row.getString("match_title"), row.getString("venue"), row.getString("category"), row.getString("status"),
                Sql.instant(row, "kickoff_at").toString(), Sql.instant(row, "issued_at").toString(),
                TicketSignature.token(id, match, row.getString("qr_signature")));
    }

    record Ticket(String id, String holderId, String reservationId, String matchId, String match, String venue,
                  String category, String status, String kickoffAt, String issuedAt, String qrToken) {
        Detail detail() {
            return new Detail(this, QrImage.png(qrToken));
        }
    }

    record Detail(Ticket ticket, String qrPngBase64) {}
}
