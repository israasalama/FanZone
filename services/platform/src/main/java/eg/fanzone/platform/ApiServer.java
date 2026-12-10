package eg.fanzone.platform;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.sql.SQLException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

final class ApiServer implements AutoCloseable {
    private static final Pattern CORRELATION_ID = Pattern.compile("[a-zA-Z0-9._-]{1,80}");
    private static final System.Logger LOG = System.getLogger(ApiServer.class.getName());

    private final HttpServer server;
    private final java.util.concurrent.ExecutorService executor = Executors.newFixedThreadPool(8);

    ApiServer(String service, Map<String, BooleanSupplier> dependencies, Map<String, ApiRoute> routes)
            throws IOException {
        server = HttpServer.create(new InetSocketAddress(8080), 64);
        server.setExecutor(executor);
        server.createContext("/health/ready", request -> handle(request, api -> {
            api.requireMethod("GET");
            if (!api.path().equals("/health/ready")) {
                throw new ApiException(404, "NOT_FOUND", "Route not found.");
            }
            Map<String, Boolean> checks = new LinkedHashMap<>();
            dependencies.forEach((name, check) -> checks.put(name, check.getAsBoolean()));
            if (checks.containsValue(false)) {
                throw new ApiException(503, "NOT_READY", "A required dependency is unavailable.");
            }
            return ApiRoute.ok(Map.of("service", service, "status", "UP", "dependencies", checks));
        }));
        routes.forEach((prefix, route) -> server.createContext(prefix, request -> handle(request, route)));
        server.createContext("/", request -> handle(request, path -> {
            throw new ApiException(404, "NOT_FOUND", "Route not found.");
        }));
    }

    void start() {
        server.start();
    }

    private static void handle(HttpExchange request, ApiRoute route) throws IOException {
        String correlationId = correlationId(request.getRequestHeaders().getFirst("X-Correlation-ID"));
        try (request) {
            try {
                ApiRoute.Response response = route.handle(new ApiRequest(request, correlationId));
                send(request, response.status(), response.body(), correlationId);
            } catch (ApiException error) {
                sendError(request, error.status(), error.code(), error.getMessage(), correlationId);
            } catch (SQLException error) {
                LOG.log(System.Logger.Level.WARNING, "Database query failed. Correlation ID {0}. SQL state {1}.",
                        correlationId, error.getSQLState());
                sendError(request, 503, "SERVICE_UNAVAILABLE", "Data is temporarily unavailable.", correlationId);
            } catch (RuntimeException error) {
                LOG.log(System.Logger.Level.ERROR, "Unexpected request error. Correlation ID " + correlationId, error);
                sendError(request, 500, "INTERNAL_ERROR", "An unexpected error occurred.", correlationId);
            }
        }
    }

    static String correlationId(String candidate) {
        if (candidate != null && CORRELATION_ID.matcher(candidate).matches()) {
            return candidate;
        }
        return UUID.randomUUID().toString();
    }

    private static void sendError(HttpExchange request, int status, String code, String message, String correlationId)
            throws IOException {
        send(request, status, Map.of("code", code, "message", message, "correlationId", correlationId), correlationId);
    }

    private static void send(HttpExchange request, int status, Object body, String correlationId) throws IOException {
        byte[] json = Json.MAPPER.writeValueAsBytes(body);
        request.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        request.getResponseHeaders().set("Cache-Control", "no-store");
        request.getResponseHeaders().set("X-Correlation-ID", correlationId);
        request.sendResponseHeaders(status, json.length);
        request.getResponseBody().write(json);
    }

    @Override
    public void close() {
        server.stop(1);
        executor.shutdown();
    }
}
