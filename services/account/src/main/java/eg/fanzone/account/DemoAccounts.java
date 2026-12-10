package eg.fanzone.account;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.Json;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.IntStream;

final class DemoAccounts {
    static final String ADMIN_EMAIL = "admin@fanzone.test";
    static final String GATE_WORKER_EMAIL = "gate@fanzone.test";

    static List<Registration> fans() {
        JsonNode data;
        try (var input = Files.newInputStream(Path.of(Database.required("ACCOUNT_SEED_FILE")))) {
            data = Json.MAPPER.readTree(input);
        } catch (IOException error) {
            throw new IllegalStateException("The local account seed file could not be read.");
        }
        JsonNode rows = data.path("fans");
        if (!rows.isArray() || rows.size() != 6) {
            throw new IllegalStateException("The local account seed must contain six fan entries.");
        }
        String password = Registration.password(data);
        List<Registration> fans = IntStream.range(0, rows.size()).mapToObj(index -> {
            JsonNode row = rows.get(index);
            return seed(Json.text(row, "name", 150), Registration.email(row), password, index + 1);
        }).toList();
        if (fans.stream().map(Registration::email).distinct().count() != 6 ||
                fans.stream().anyMatch(fan -> reservedEmail(fan.email()))) {
            throw new IllegalStateException("The local seed needs distinct Fan and staff email addresses.");
        }
        return fans;
    }

    static Registration admin() {
        return seed("Admin", ADMIN_EMAIL, "987654321", 7);
    }

    static Registration gateWorker() {
        return seed("FanZone Gate Worker", GATE_WORKER_EMAIL, "987654321", 8);
    }

    static boolean reservedEmail(String email) {
        return email.equals(ADMIN_EMAIL) || email.equals(GATE_WORKER_EMAIL);
    }

    private static Registration seed(String name, String email, String password, int number) {
        return Registration.from(Json.MAPPER.createObjectNode()
                .put("fullName", name).put("email", email).put("phone", "0100000000" + number)
                .put("password", password).put("confirmPassword", password)
                .put("identityType", "NATIONAL_ID").put("identityNumber", "0000000000000" + number));
    }
}
