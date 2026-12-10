package eg.fanzone.account;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;

final class IdentityDocuments {
    private final byte[] key;

    IdentityDocuments(byte[] key) {
        this.key = key;
    }

    byte[] fingerprint(Registration record) {
        return hmac(record.type() + ":" + record.document());
    }

    byte[] encrypt(String userId, Registration record) {
        byte[] nonce = Passwords.random(12);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(hmac("account-document-encryption-v1"), "AES"),
                    new GCMParameterSpec(128, nonce));
            cipher.updateAAD((userId + ":" + record.type()).getBytes(StandardCharsets.UTF_8));
            byte[] encrypted = cipher.doFinal(record.document().getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.allocate(nonce.length + encrypted.length).put(nonce).put(encrypted).array();
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException("Account identity encryption failed.", error);
        }
    }

    private byte[] hmac(String value) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(value.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException("Account identity fingerprinting failed.", error);
        }
    }
}
