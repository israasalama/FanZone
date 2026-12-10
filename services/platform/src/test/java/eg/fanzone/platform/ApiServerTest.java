package eg.fanzone.platform;

import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

class ApiServerTest {
    @Test
    void preservesValidCorrelationId() {
        assertEquals("reservation_17.checkout-1", ApiServer.correlationId("reservation_17.checkout-1"));
    }

    @Test
    void replacesMissingOrMalformedCorrelationId() {
        String missing = ApiServer.correlationId(null);
        String malformed = ApiServer.correlationId("invalid value");
        assertEquals(missing, UUID.fromString(missing).toString());
        assertEquals(malformed, UUID.fromString(malformed).toString());
        assertNotEquals(missing, malformed);
    }
}
