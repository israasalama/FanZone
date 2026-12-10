package eg.fanzone.ticketing;

import eg.fanzone.platform.Database;
import eg.fanzone.platform.Sql;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.sql.SQLException;
import java.util.Base64;
import java.util.UUID;

final class TicketSignature {
    private static final String VERSION = "FZ1";
    private static final String SIGNATURE = "SHA256withECDSAinP1363Format";
    private static final Base64.Encoder ENCODE = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder DECODE = Base64.getUrlDecoder();
    private final KeyPair keys;

    TicketSignature(KeyPair keys) {
        this.keys = keys;
    }

    static TicketSignature load(Database database) throws SQLException, GeneralSecurityException {
        KeyPair generated = generate();
        try (var db = database.open()) {
            Sql.update(db, """
                    INSERT INTO ticket_signing_key VALUES(1,?,?) ON DUPLICATE KEY UPDATE id=ticket_signing_key.id
                    """, generated.getPublic().getEncoded(), generated.getPrivate().getEncoded());
            var stored = Sql.one(db, "SELECT public_key,private_key FROM ticket_signing_key WHERE id=1",
                    row -> new Encoded(row.getBytes(1), row.getBytes(2)));
            KeyFactory factory = KeyFactory.getInstance("EC");
            return new TicketSignature(new KeyPair(factory.generatePublic(new X509EncodedKeySpec(stored.publicKey())),
                    factory.generatePrivate(new PKCS8EncodedKeySpec(stored.privateKey()))));
        }
    }

    static KeyPair generate() throws GeneralSecurityException {
        var generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        return generator.generateKeyPair();
    }

    String sign(String ticketId, String matchId) {
        try {
            Signature signer = Signature.getInstance(SIGNATURE);
            signer.initSign(keys.getPrivate());
            signer.update(unsigned(ticketId, matchId).getBytes(StandardCharsets.US_ASCII));
            return ENCODE.encodeToString(signer.sign());
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException(error);
        }
    }

    static String token(String ticketId, String matchId, String signature) {
        return unsigned(ticketId, matchId) + "." + signature;
    }

    private static String unsigned(String ticketId, String matchId) {
        return VERSION + "." + ENCODE.encodeToString((ticketId + "\n" + matchId).getBytes(StandardCharsets.UTF_8));
    }

    String publicKey() {
        return Base64.getEncoder().encodeToString(keys.getPublic().getEncoded());
    }

    Verification verify(String token) {
        if (token.length() > 512) {
            return new Verification("INVALID", null, null);
        }
        String[] parts = token.split("\\.", -1);
        if (parts.length != 3 || !parts[0].equals(VERSION)) {
            return new Verification("INVALID", null, null);
        }
        try {
            byte[] payload = DECODE.decode(parts[1]);
            byte[] signature = DECODE.decode(parts[2]);
            String[] fields = new String(payload, StandardCharsets.UTF_8).split("\n", -1);
            if (fields.length != 2 || !UUID.fromString(fields[0]).toString().equals(fields[0]) ||
                    !fields[1].matches("[a-z0-9-]{1,40}")) {
                return new Verification("INVALID", null, null);
            }
            if (!ENCODE.encodeToString(payload).equals(parts[1]) ||
                    !ENCODE.encodeToString(signature).equals(parts[2]) || signature.length != 64) {
                return new Verification("ALTERED", null, null);
            }
            Signature verifier = Signature.getInstance(SIGNATURE);
            verifier.initVerify(keys.getPublic());
            verifier.update((parts[0] + "." + parts[1]).getBytes(StandardCharsets.US_ASCII));
            if (!verifier.verify(signature)) {
                return new Verification("ALTERED", null, null);
            }
            return new Verification("VALID", fields[0], fields[1]);
        } catch (GeneralSecurityException | IllegalArgumentException error) {
            return new Verification("INVALID", null, null);
        }
    }

    record Verification(String outcome, String ticketId, String matchId) {}
    private record Encoded(byte[] publicKey, byte[] privateKey) {}
}
