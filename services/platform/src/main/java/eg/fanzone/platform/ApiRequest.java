package eg.fanzone.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpExchange;

import java.io.IOException;
import java.util.Arrays;

public record ApiRequest(HttpExchange exchange, String correlationId) {
    public String path() {
        return exchange.getRequestURI().getPath();
    }

    public String method() {
        return exchange.getRequestMethod();
    }

    public String header(String name) {
        return exchange.getRequestHeaders().getFirst(name);
    }

    public void requireMethod(String... allowed) {
        if (!Arrays.asList(allowed).contains(method())) {
            exchange.getResponseHeaders().set("Allow", String.join(", ", allowed));
            throw new ApiException(405, "METHOD_NOT_ALLOWED", "That method is unavailable for this route.");
        }
    }

    public JsonNode body() throws IOException {
        byte[] bytes = exchange.getRequestBody().readNBytes(32769);
        if (bytes.length > 32768) {
            throw new ApiException(413, "BODY_TOO_LARGE", "The request body is too large.");
        }
        try {
            JsonNode body = Json.MAPPER.readTree(bytes);
            if (body != null && body.isObject()) {
                return body;
            }
        } catch (com.fasterxml.jackson.core.JacksonException ignored) {
            // Malformed JSON has the same public error as a non-object body.
        }
        throw Json.invalid("Provide a valid JSON object.");
    }
}
