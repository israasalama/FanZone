package eg.fanzone.platform;

import com.fasterxml.jackson.databind.JsonNode;

import java.io.IOException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Map;
import java.util.UUID;

public final class Outbox {
    private static final System.Logger LOG = System.getLogger(Outbox.class.getName());

    private Outbox() {}

    public static void write(Connection connection, String type, String topic, String correlation, Object payload)
            throws SQLException {
        Sql.update(connection, """
                INSERT INTO outbox_event (event_id,event_type,routing_key,correlation_id,payload)
                VALUES (?,?,?,?,?)
                """, UUID.randomUUID().toString(), type, topic, correlation, Json.MAPPER.valueToTree(payload).toString());
    }

    public static void publishPending(Database database, EventBroker broker, String producer) {
        try (Connection connection = database.open()) {
            var pending = Sql.rows(connection, """
                    SELECT event_id,event_type,routing_key,correlation_id,payload,occurred_at
                    FROM outbox_event WHERE sent_at IS NULL ORDER BY occurred_at,event_id LIMIT 20
                    """, row -> new Pending(row.getString("event_id"), row.getString("event_type"),
                    row.getString("routing_key"), row.getString("correlation_id"), row.getString("payload"),
                    Sql.instant(row, "occurred_at").toString()));
            for (Pending item : pending) {
                var envelope = Map.of("eventId", item.id(), "eventType", item.type(), "version", 1,
                        "correlationId", item.correlation(), "occurredAt", item.time(), "producer", producer,
                        "payload", Json.MAPPER.readTree(item.payload()));
                broker.publish(item.topic(), Json.MAPPER.writeValueAsBytes(envelope));
                Sql.update(connection, "UPDATE outbox_event SET sent_at=UTC_TIMESTAMP(6) WHERE event_id=?", item.id());
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } catch (Exception error) {
            LOG.log(System.Logger.Level.WARNING, producer + " outbox publication will retry.", error);
        }
    }

    public static Event read(byte[] body, String producer) throws IOException {
        JsonNode event = Json.MAPPER.readTree(body);
        if (event.path("version").asInt() != 1 || !producer.equals(event.path("producer").asText()) ||
                !event.path("payload").isObject()) {
            throw new IOException("Unsupported event envelope.");
        }
        return new Event(Json.uuid(event, "eventId"), Json.text(event, "eventType", 60),
                Json.text(event, "correlationId", 80), event.path("payload"));
    }

    public static boolean claim(Connection connection, Event event) throws SQLException {
        try {
            Sql.update(connection, "INSERT INTO processed_event (event_id) VALUES (?)", event.id());
            return true;
        } catch (SQLException error) {
            if (Sql.duplicate(error)) {
                return false;
            }
            throw error;
        }
    }

    public record Event(String id, String type, String correlation, JsonNode payload) {}
    private record Pending(String id, String type, String topic, String correlation, String payload, String time) {}
}
