package eg.fanzone.account;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import eg.fanzone.platform.ApiException;

import java.text.ParseException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.UUID;

record Tokens(byte[] key) {
    private static final String ISSUER = "fanzone-account";
    private static final String AUDIENCE = "fanzone";

    String sign(Session session) {
        SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), new JWTClaimsSet.Builder()
                .issuer(ISSUER).audience(AUDIENCE).subject(session.userId()).jwtID(session.id()).claim("role", session.role())
                .issueTime(Date.from(Instant.now())).expirationTime(Date.from(session.expiresAt())).build());
        try {
            jwt.sign(new MACSigner(key));
            return jwt.serialize();
        } catch (JOSEException error) {
            throw new IllegalStateException(error);
        }
    }

    Session verify(String header) {
        if (header != null && header.startsWith("Bearer ") && header.length() <= 2048) {
            try {
                SignedJWT jwt = SignedJWT.parse(header.substring(7));
                if (JWSAlgorithm.HS256.equals(jwt.getHeader().getAlgorithm()) && jwt.verify(new MACVerifier(key))) {
                    JWTClaimsSet claims = jwt.getJWTClaimsSet();
                    Date expiry = claims.getExpirationTime();
                    if (ISSUER.equals(claims.getIssuer()) && claims.getAudience().contains(AUDIENCE) && expiry != null &&
                            expiry.toInstant().isAfter(Instant.now())) {
                        String subject = UUID.fromString(claims.getSubject()).toString();
                        String id = UUID.fromString(claims.getJWTID()).toString();
                        String role = claims.getStringClaim("role");
                        if (role != null) {
                            return new Session(id, subject, role, expiry.toInstant());
                        }
                    }
                }
            } catch (ParseException | JOSEException | IllegalArgumentException | NullPointerException ignored) {
                // Return one public result for malformed, expired and invalid credentials.
            }
        }
        throw unauthenticated();
    }

    static Session create(String userId, String role) {
        return new Session(UUID.randomUUID().toString(), userId, role,
                Instant.now().plus(8, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS));
    }

    static ApiException unauthenticated() {
        return new ApiException(401, "UNAUTHENTICATED", "Sign in to continue.");
    }

    record Session(String id, String userId, String role, Instant expiresAt) {}
}
