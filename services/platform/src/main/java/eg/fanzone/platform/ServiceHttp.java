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

public final class ServiceHttp {
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    private final String base;

    public ServiceHttp(String base) {
        this.base = base;
    }

    public JsonNode post(String path, Object body, Map<String, String> headers, String correlation) throws IOException {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(base + path))
                .timeout(Duration.ofSeconds(4))
                .header("X-Correlation-ID", correlation)
                .header("Content-Type", "application/json");
        headers.forEach(request::header);
        try {
            HttpResponse<byte[]> reply = client.send(request.POST(
                    HttpRequest.BodyPublishers.ofByteArray(Json.MAPPER.writeValueAsBytes(body))).build(),
                    HttpResponse.BodyHandlers.ofByteArray());
            JsonNode response = Json.MAPPER.readTree(reply.body());
            if (reply.statusCode() >= 200 && reply.statusCode() < 300) {
                return response;
            }
            if (reply.statusCode() >= 400 && reply.statusCode() < 500 && response.has("code")) {
                throw new ApiException(reply.statusCode(), response.path("code").asText(), response.path("message").asText());
            }
            throw new IOException("Service HTTP call returned " + reply.statusCode());
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IOException(error);
        }
    }

    public static boolean sameSecret(String expected, String supplied) {
        return supplied != null && MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8),
                supplied.getBytes(StandardCharsets.UTF_8));
    }

    public static void require(ApiRequest request, String setting) {
        if (!sameSecret(Database.required(setting), request.header("X-Service-Token"))) {
            throw new ApiException(403, "FORBIDDEN", "A service credential is required.");
        }
    }
}
