package eg.fanzone.notification;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.ServiceHttp;
import eg.fanzone.platform.Sql;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

final class MailDeliveries {
    private static final System.Logger LOG = System.getLogger(MailDeliveries.class.getName());
    private static final int[] RETRY_SECONDS = {5, 15, 30, 0};
    private final Database database;
    private final SmtpDelivery smtp;
    private final InternalAccount account = new InternalAccount();
    private final ServiceHttp ticketing = new ServiceHttp(System.getenv().getOrDefault("TICKETING_URL", "http://ticketing:8080"));
    private final ServiceHttp booking = new ServiceHttp(System.getenv().getOrDefault("BOOKING_URL", "http://booking:8080"));
    private final String origin = System.getenv().getOrDefault("PUBLIC_URL", "https://localhost:8443");

    MailDeliveries(Database database, SmtpDelivery smtp) {
        this.database = database;
        this.smtp = smtp;
    }

    void receive(byte[] body) throws IOException, SQLException {
        JsonNode event = Json.MAPPER.readTree(body);
        String type = Json.text(event, "eventType", 60);
        Kind kind = Kind.from(type);
        String producer = kind == Kind.TICKET ? "ticketing" : "booking";
        if (event.path("version").asInt() != 1 || !producer.equals(event.path("producer").asText())) {
            throw new IOException("Unsupported notification event.");
        }
        JsonNode payload = event.path("payload");
        String eventId = Json.uuid(event, "eventId");
        String correlation = Json.text(event, "correlationId", 80);
        String userId;
        String resource;
        String decision = null;
        if (kind == Kind.BOOKING) {
            // Existing version-1 events did not identify the buyer.
            if (!payload.hasNonNull("buyerId")) return;
            userId = Json.uuid(payload, "buyerId");
            resource = Json.uuid(payload, "reservationId");
            JsonNode items = payload.path("items");
            if (!items.isArray() || items.isEmpty()) throw new IOException("Missing confirmed items.");
            for (JsonNode item : items) {
                if (userId.equals(Json.uuid(item, "holderId"))) return;
            }
        } else {
            userId = Json.uuid(payload, "recipientId");
            resource = Json.uuid(payload, kind == Kind.TICKET ? "ticketId" : "authorizationId");
            if (type.equals("AuthorizationDecided")) {
                decision = Json.text(payload, "decision", 16);
                if (!decision.equals("APPROVED") && !decision.equals("REJECTED")) {
                    throw new IOException("Unsupported authorization result.");
                }
            }
        }
        String authorizationDecision = decision;
        database.transaction(connection -> {
            String id = UUID.randomUUID().toString();
            try {
                Sql.update(connection, """
                        INSERT INTO email_log (id,user_id,event_id,email_type,status)
                        VALUES (?,?,?,?,'PENDING')
                        """, id, userId, eventId, type);
            } catch (SQLException error) {
                if (Sql.duplicate(error)) return null;
                throw error;
            }
            switch (kind) {
                case BOOKING -> Sql.update(connection,
                        "INSERT INTO booking_email_delivery (email_log_id,reservation_id,correlation_id) VALUES (?,?,?)",
                        id, resource, correlation);
                case TICKET -> Sql.update(connection,
                        "INSERT INTO ticket_email_delivery (email_log_id,ticket_id,correlation_id) VALUES (?,?,?)",
                        id, resource, correlation);
                case AUTHORIZATION -> Sql.update(connection,
                        "INSERT INTO email_delivery (email_log_id,authorization_id,decision,correlation_id) VALUES (?,?,?,?)",
                        id, resource, authorizationDecision, correlation);
            }
            return null;
        });
    }

    void sendPending() {
        try (var connection = database.open()) {
            var pending = Sql.rows(connection, """
                    SELECT l.id,COALESCE(a.authorization_id,t.ticket_id,b.reservation_id) AS resource_id,a.decision,
                        COALESCE(a.correlation_id,t.correlation_id,b.correlation_id) AS correlation_id,
                        COALESCE(a.attempts,t.attempts,b.attempts) AS attempts,
                        COALESCE(a.retry_at,t.retry_at,b.retry_at) AS retry_at,l.email_type,l.user_id
                    FROM email_log l LEFT JOIN email_delivery a ON a.email_log_id=l.id
                    LEFT JOIN ticket_email_delivery t ON t.email_log_id=l.id
                    LEFT JOIN booking_email_delivery b ON b.email_log_id=l.id
                    WHERE l.status='PENDING' AND COALESCE(a.retry_at,t.retry_at,b.retry_at)<=UTC_TIMESTAMP(6)
                    ORDER BY retry_at,l.id LIMIT 10
                    """, row -> new Delivery(row.getString("id"), row.getString("resource_id"), row.getString("decision"),
                    row.getString("correlation_id"), row.getString("user_id"), row.getInt("attempts"),
                    Kind.from(row.getString("email_type"))));
            for (Delivery job : pending) {
                try {
                    send(job);
                } catch (Exception error) {
                    failed(job);
                    LOG.log(System.Logger.Level.WARNING, "Email delivery {0}, attempt {1}, failed ({2}).",
                            job.id(), job.attempts() + 1, error.getClass().getSimpleName());
                    continue;
                }
                Sql.update(connection, "UPDATE email_log SET status='SENT', sent_at=UTC_TIMESTAMP(6) WHERE id=?", job.id());
            }
        } catch (SQLException | RuntimeException error) {
            LOG.log(System.Logger.Level.WARNING, "The notification worker will retry.");
        }
    }

    private void send(Delivery job) throws Exception {
        JsonNode recipient = account.call("/internal/recipient", Map.of("userId", job.userId()), null, job.correlation());
        var message = smtp.message(Json.text(recipient, "email", 254), job.id());
        switch (job.kind()) {
            case AUTHORIZATION -> {
                boolean requested = job.decision() == null;
                String decision = requested ? "" : job.decision().toLowerCase(Locale.ROOT);
                message.setSubject(requested ? "FanZone friend authorization requested" : "FanZone friend authorization " + decision,
                        StandardCharsets.UTF_8.name());
                String explanation = requested ? "A fan requested your permission to buy a ticket for you."
                        : "Your friend " + decision + " the ticket request.";
                String next = requested ? "Open Friend requests and review the authorization reference below."
                        : "Open My bookings to review the authorization decision.";
                String path = requested ? "/?authorization=" + job.resourceId() + "#workspace" : "/#workspace";
                message.setText(explanation + "\n\n" + next + "\nAuthorization reference: " + job.resourceId()
                        + "\n\nApproval and rejection require you to sign in to the local FanZone application on the demo computer."
                        + "\nIf you are on that computer, use this shortcut: " + origin + path
                        + "\n\nFanZone university demonstration", StandardCharsets.UTF_8.name());
            }
            case TICKET -> {
                JsonNode detail = ticketing.post("/internal/ticket-mail", Map.of("ticketId", job.resourceId()),
                        Map.of("X-Service-Token", Database.required("TICKET_MAIL_TOKEN")), job.correlation());
                JsonNode ticket = detail.path("ticket");
                if (!job.userId().equals(Json.uuid(ticket, "holderId"))) {
                    throw new IOException("Ticket holder does not match the delivery.");
                }
                String reservation = Json.uuid(ticket, "reservationId");
                JsonNode purchase = purchase(job, reservation);
                new PurchaseMail(Json.text(recipient, "name", 150), Json.text(ticket, "match", 230),
                        Json.text(ticket, "venue", 100), Json.instant(ticket, "kickoffAt"), Json.text(ticket, "category", 100),
                        amount(purchase, "unitPriceEgp"), reservation, 1, job.resourceId())
                        .apply(message, Base64.getDecoder().decode(Json.text(detail, "qrPngBase64", 1048576)));
            }
            case BOOKING -> {
                JsonNode purchase = purchase(job, job.resourceId());
                new PurchaseMail(Json.text(recipient, "name", 150), Json.text(purchase, "match", 230),
                        Json.text(purchase, "venue", 100), Json.instant(purchase, "kickoffAt"), Json.text(purchase, "category", 100),
                        amount(purchase, "totalAmountEgp"), job.resourceId(), Json.positiveInt(purchase, "quantity"), null)
                        .apply(message, null);
            }
        }
        smtp.send(message);
    }

    private JsonNode purchase(Delivery job, String reservation) throws IOException {
        return booking.post("/internal/email-booking", Map.of("reservationId", reservation, "userId", job.userId()),
                Map.of("X-Service-Token", Database.required("BOOKING_MAIL_TOKEN")), job.correlation());
    }

    private static BigDecimal amount(JsonNode purchase, String field) throws IOException {
        JsonNode value = purchase.path(field);
        if (!value.isNumber() || value.decimalValue().signum() < 0) {
            throw new IOException("Booking price not available for the recipient.");
        }
        return value.decimalValue();
    }

    private void failed(Delivery job) throws SQLException {
        int attempt = job.attempts() + 1;
        int delay = RETRY_SECONDS[Math.min(attempt, RETRY_SECONDS.length) - 1];
        database.transaction(connection -> {
            Sql.update(connection, """
                    UPDATE %s SET attempts=attempts+1,retry_at=TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(6))
                    WHERE email_log_id=?
                    """.formatted(job.kind().table), delay, job.id());
            if (attempt >= RETRY_SECONDS.length) {
                Sql.update(connection, "UPDATE email_log SET status='FAILED' WHERE id=?", job.id());
            }
            return null;
        });
    }

    private enum Kind {
        AUTHORIZATION("email_delivery"), BOOKING("booking_email_delivery"), TICKET("ticket_email_delivery");

        private final String table;

        Kind(String table) {
            this.table = table;
        }

        static Kind from(String type) {
            return switch (type) {
                case "AuthorizationRequested", "AuthorizationDecided" -> AUTHORIZATION;
                case "BookingConfirmed" -> BOOKING;
                case "TicketIssued" -> TICKET;
                default -> throw new IllegalArgumentException("Unsupported notification event.");
            };
        }
    }

    private record Delivery(String id, String resourceId, String decision, String correlation, String userId,
                            int attempts, Kind kind) {}
}
