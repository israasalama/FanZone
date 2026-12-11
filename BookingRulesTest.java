package eg.fanzone.booking;

import eg.fanzone.platform.ApiException;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class BookingRulesTest {
    private static final Instant NOW = Instant.parse("2026-11-28T12:00:00Z");

    @Test
    void holdDeadlineIsExactlyTenMinutesLater() {
        assertEquals(NOW.plusSeconds(600), BookingRules.deadline(NOW));
    }

    @Test
    void allowsReleaseAtPublicationButRejectsEarlyReleaseAndPostKickoffRelease() {
        assertDoesNotThrow(() -> BookingRules.releaseSchedule(NOW, NOW, NOW.plusSeconds(1)));
        assertThrows(ApiException.class, () -> BookingRules.releaseSchedule(NOW, NOW.minusSeconds(1), NOW.plusSeconds(1)));
        assertThrows(ApiException.class, () -> BookingRules.releaseSchedule(NOW, NOW.plusSeconds(1), NOW.plusSeconds(1)));
    }
}
