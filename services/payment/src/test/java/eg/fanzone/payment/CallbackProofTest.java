package eg.fanzone.payment;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

class CallbackProofTest {
    @Test
    void authenticatesAmountReferenceAndOutcomeWithCanonicalDecimal() {
        byte[] key = new byte[32];
        var valid = new CallbackProof("delivery", "payment", "demo-ref", new BigDecimal("450.00"), "SUCCEEDED");
        assertEquals(valid.sign(key),
                new CallbackProof("delivery", "payment", "demo-ref", new BigDecimal("450"), "SUCCEEDED").sign(key));
        assertNotEquals(valid.sign(key),
                new CallbackProof("delivery", "payment", "demo-ref", new BigDecimal("451"), "SUCCEEDED").sign(key));
        assertNotEquals(valid.sign(key),
                new CallbackProof("delivery", "payment", "demo-ref", new BigDecimal("450"), "FAILED").sign(key));
        assertNotEquals(valid.sign(key),
                new CallbackProof("delivery", "payment", "wrong-ref", new BigDecimal("450"), "SUCCEEDED").sign(key));
    }
}
