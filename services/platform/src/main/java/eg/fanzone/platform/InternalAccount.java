package eg.fanzone.platform;

import com.fasterxml.jackson.databind.JsonNode;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Map;

public final class InternalAccount {
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    private final String base = System.getenv().getOrDefault("ACCOUNT_URL", "http://account:8080");
    private final String credential = Database.required("INTERNAL_TOKEN");

    public static void requireService(ApiRequest request) {
        String supplied = request.header("X-Service-Token");
        if (supplied == null || !MessageDigest.isEqual(Database.required("INTERNAL_TOKEN").getBytes(StandardCharsets.UTF_8),
                supplied.getBytes(StandardCharsets.UTF_8))) {
            throw new ApiException(403, "FORBIDDEN", "A service credential is required.");
        }
    }

    public Viewer viewer(ApiRequest request) {
        String bearer = request.header("Authorization");
        if (bearer == null) {
            throw new ApiException(401, "UNAUTHENTICATED", "Sign in to continue.");
        }
        JsonNode response = call("/internal/session", Map.of(), bearer, request.correlationId());
        return new Viewer(response.path("id").asText(), response.path("name").asText(), response.path("role").asText());
    }

    public JsonNode call(String path, Object body, String bearer, String correlation) {
        try {
            HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(base + path))
                    .timeout(Duration.ofSeconds(4))
                    .header("X-Service-Token", credential)
                    .header("X-Correlation-ID", correlation)
                    .header("Content-Type", "application/json");
            if (bearer != null) {
                request.header("Authorization", bearer);
            }
            HttpResponse<byte[]> response = client.send(request.POST(
                    HttpRequest.BodyPublishers.ofByteArray(Json.MAPPER.writeValueAsBytes(body))).build(),
                    HttpResponse.BodyHandlers.ofByteArray());
            JsonNode data = Json.MAPPER.readTree(response.body());
            if (response.statusCode() == 200) {
                return data;
            }
            if (response.statusCode() < 500 && data.has("code")) {
                throw new ApiException(response.statusCode(), data.path("code").asText(), data.path("message").asText());
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {
            // Keep downstream failures in the service error envelope.
        }
        throw new ApiException(503, "ACCOUNT_UNAVAILABLE", "Account checks are temporarily unavailable.");
    }

    public record Viewer(String id, String name, String role) {}
}
