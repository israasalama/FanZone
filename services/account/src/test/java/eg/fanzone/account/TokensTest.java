package eg.fanzone.account;

import eg.fanzone.platform.ApiException;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class TokensTest {
    private final Tokens tokens = new Tokens(new byte[32]);

    @Test
    void verifiesIssuedSubjectRoleSessionAndExpiry() {
        var session = Tokens.create(UUID.randomUUID().toString(), "GATE_WORKER");
        assertEquals(session, tokens.verify("Bearer " + tokens.sign(session)));
    }

    @Test
    void rejectsChangedSignature() {
        String token = tokens.sign(Tokens.create(UUID.randomUUID().toString(), "ADMIN"));
        int signature = token.lastIndexOf('.') + 1;
        char replacement = token.charAt(signature) == 'A' ? 'B' : 'A';
        String tampered = token.substring(0, signature) + replacement + token.substring(signature + 1);
        assertThrows(ApiException.class, () -> tokens.verify("Bearer " + tampered));
    }

    @Test
    void rejectsExpiredSession() {
        var expired = new Tokens.Session(UUID.randomUUID().toString(), UUID.randomUUID().toString(), "GATE_WORKER",
                Instant.now().minusSeconds(1));
        assertThrows(ApiException.class, () -> tokens.verify("Bearer " + tokens.sign(expired)));
    }
}
