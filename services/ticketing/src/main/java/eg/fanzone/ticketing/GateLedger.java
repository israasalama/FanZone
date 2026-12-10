package eg.fanzone.ticketing;

import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.ApiRequest;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.ServiceHttp;
import eg.fanzone.platform.Sql;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.HexFormat;
import java.util.Map;

final class GateLedger {
    private final Database database;
    private final TicketSignature keys;

    GateLedger(Database database, TicketSignature keys) {
        this.database = database;
        this.keys = keys;
    }

    static String identify(ApiRequest request) {
        String gate = request.header("X-Gate-ID");
        if (gate != null && (gate.equals("gate-a") || gate.equals("gate-b"))) {
            String variable = gate.equals("gate-a") ? "GATE_A_KEY" : "GATE_B_KEY";
            if (ServiceHttp.sameSecret(Database.required(variable), request.header("X-Gate-Key"))) {
                return gate;
            }
        }
        throw new ApiException(401, "GATE_UNAUTHENTICATED", "Enter the credentials for this gate.");
    }

    Object snapshot() throws SQLException {
        return database.transaction(db -> {
            var candidates = Sql.rows(db, "SELECT id,match_id,qr_signature FROM ticket WHERE status='VALID' ORDER BY id",
                    row -> {
                        String id = row.getString("id");
                        String match = row.getString("match_id");
                        return Map.of("ticketId", id, "matchId", match,
                                "tokenHash", fingerprint(TicketSignature.token(id, match, row.getString("qr_signature"))));
                    });
            var matches = Sql.rows(db, """
                    SELECT t.match_id, MAX(d.match_title) AS title FROM ticket t JOIN ticket_detail d ON d.ticket_id=t.id
                    GROUP BY t.match_id ORDER BY title
                    """, row -> Map.of("id", row.getString("match_id"), "title", row.getString("title")));
            return Map.of("version", 1, "createdAt", Sql.now(db).toString(), "publicKey", keys.publicKey(),
                    "tickets", candidates, "matches", matches);
        });
    }

    Scan scan(String gate, String id, String token, String match, boolean offline, String localOutcome) throws SQLException {
        TicketSignature.Verification proof = keys.verify(token);
        String input = fingerprint(token + "\n" + match + "\n" + offline + "\n" + localOutcome);
        return database.transaction(db -> {
            try {
                Sql.update(db, """
                        INSERT INTO scan_record (gate_id,scan_id,input_hash,match_id,outcome,offline,received_at)
                        VALUES (?,?,?,?,'RECEIVED',?,UTC_TIMESTAMP(6))
                        """, gate, id, input, match, offline);
            } catch (SQLException error) {
                if (!Sql.duplicate(error)) {
                    throw error;
                }
                var prior = Sql.one(db, "SELECT input_hash,outcome,ticket_id FROM scan_record WHERE gate_id=? AND scan_id=?",
                        row -> new Prior(row.getString("input_hash"), row.getString("outcome"), row.getString("ticket_id")), gate, id);
                if (!input.equals(prior.input())) {
                    throw new ApiException(409, "SCAN_CONFLICT", "This scan identifier is already in use.");
                }
                return new Scan(id, prior.outcome(), prior.ticket(), true);
            }
            Decision decision = decide(db, gate, match, offline, localOutcome, proof, fingerprint(token));
            Sql.update(db, "UPDATE scan_record SET outcome=?,ticket_id=? WHERE gate_id=? AND scan_id=?",
                    decision.outcome(), decision.ticket(), gate, id);
            return new Scan(id, decision.outcome(), decision.ticket(), false);
        });
    }

    private static Decision decide(Connection db, String gate, String match, boolean offline, String localOutcome,
                                   TicketSignature.Verification proof, String tokenHash) throws SQLException {
        if (!proof.outcome().equals("VALID")) {
            return new Decision(proof.outcome(), null);
        }
        String ticket = proof.ticketId();
        var stored = Sql.one(db, "SELECT match_id,status,qr_signature FROM ticket WHERE id=? FOR UPDATE",
                row -> new Stored(row.getString("match_id"), row.getString("status"), row.getString("qr_signature")), ticket);
        if (stored == null || !stored.match().equals(proof.matchId())) {
            return new Decision("INVALID", null);
        }
        if (!fingerprint(TicketSignature.token(ticket, stored.match(), stored.signature())).equals(tokenHash)) {
            return new Decision("ALTERED", ticket);
        }
        if (!stored.match().equals(match)) {
            return new Decision("WRONG_MATCH", ticket);
        }
        if (offline && !localOutcome.equals("ACCEPTED")) {
            return new Decision(localOutcome, ticket);
        }
        if (!stored.status().equals("VALID")) {
            String first = Sql.one(db, "SELECT gate_id FROM scan_record WHERE ticket_id=? AND outcome='ACCEPTED' LIMIT 1",
                    row -> row.getString(1), ticket);
            return new Decision(offline && first != null && !first.equals(gate) ? "CROSS_GATE_REPLAY" : "REUSED", ticket);
        }
        Sql.update(db, "UPDATE ticket SET status='USED' WHERE id=?", ticket);
        return new Decision("ACCEPTED", ticket);
    }

    Object audit(String gate) throws SQLException {
        try (var db = database.open()) {
            var records = Sql.rows(db, """
                    SELECT scan_id,match_id,outcome,offline,received_at FROM scan_record WHERE gate_id=?
                    ORDER BY received_at DESC,scan_id DESC LIMIT 30
                    """, row -> Map.of("scanId", row.getString("scan_id"), "matchId", row.getString("match_id"),
                    "outcome", row.getString("outcome"), "offline", row.getBoolean("offline"),
                    "receivedAt", Sql.instant(row, "received_at").toString()), gate);
            int recent = Sql.one(db, """
                    SELECT COUNT(*) FROM scan_record WHERE gate_id=? AND outcome<>'ACCEPTED'
                    AND received_at >= DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 5 MINUTE)
                    """, row -> row.getInt(1), gate);
            return Map.of("records", records, "recentRejections", recent, "staffAlert", recent >= 3);
        }
    }

    private static String fingerprint(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    record Scan(String scanId, String outcome, String ticketId, boolean duplicate) {}
    private record Prior(String input, String outcome, String ticket) {}
    private record Stored(String match, String status, String signature) {}
    private record Decision(String outcome, String ticket) {}
}
