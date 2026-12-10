package eg.fanzone.ticketing;

import eg.fanzone.platform.ApiException;
import eg.fanzone.platform.ApiRequest;
import eg.fanzone.platform.ApiRoute;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.InternalAccount;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Outbox;
import eg.fanzone.platform.ServiceHttp;
import eg.fanzone.platform.ServiceRuntime;

import java.io.IOException;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class TicketingService {
    private static final String TICKETS = "/api/v1/tickets";
    private static final String GATE = "/api/v1/gate";
    private final InternalAccount account = new InternalAccount();
    private TicketLedger tickets;
    private GateLedger gates;

    public static void main(String[] args) throws Exception {
        var database = Database.fromEnvironment();
        var service = new TicketingService();
        ServiceRuntime.start("ticketing", database, List.of("booking.confirmed"),
                Map.of(TICKETS, service::tickets, GATE, service::gate, "/internal/ticket-mail", service::mail),
                Map.of(), broker -> {
                    database.migrate("/phase3.sql");
                    var keys = TicketSignature.load(database);
                    service.tickets = new TicketLedger(database, keys);
                    service.gates = new GateLedger(database, keys);
                    broker.consume("ticketing", service.tickets::issue);
                    var jobs = Executors.newSingleThreadScheduledExecutor(Thread.ofPlatform().name("ticket-outbox").daemon().factory());
                    jobs.scheduleWithFixedDelay(() -> Outbox.publishPending(database, broker, "ticketing"), 0, 1, TimeUnit.SECONDS);
                });
    }

    private ApiRoute.Response tickets(ApiRequest request) throws SQLException {
        request.requireMethod("GET");
        var fan = account.viewer(request);
        if (!fan.role().equals("FAN")) {
            throw new ApiException(403, "FORBIDDEN", "Only ticket holders can see their tickets.");
        }
        if (request.path().equals(TICKETS + "/me")) {
            return ApiRoute.ok(Map.of("tickets", tickets.forHolder(fan.id())));
        }
        if (!request.path().startsWith(TICKETS + "/")) {
            throw missing();
        }
        String id = Json.uuid(request.path().substring(TICKETS.length() + 1));
        return ApiRoute.ok(tickets.ticket(id, fan.id()).detail());
    }

    private ApiRoute.Response mail(ApiRequest request) throws SQLException, IOException {
        request.requireMethod("POST");
        ServiceHttp.require(request, "TICKET_MAIL_TOKEN");
        if (!request.path().equals("/internal/ticket-mail")) {
            throw missing();
        }
        return ApiRoute.ok(tickets.ticket(Json.uuid(request.body(), "ticketId"), null).detail());
    }

    private ApiRoute.Response gate(ApiRequest request) throws SQLException, IOException {
        if (!account.viewer(request).role().equals("GATE_WORKER")) {
            throw new ApiException(403, "FORBIDDEN", "Only Gate Workers can access gate operations.");
        }
        String identity = GateLedger.identify(request);
        switch (request.path()) {
            case GATE + "/valid-tickets" -> {
                request.requireMethod("GET");
                return ApiRoute.ok(gates.snapshot());
            }
            case GATE + "/audit" -> {
                request.requireMethod("GET");
                return ApiRoute.ok(gates.audit(identity));
            }
            case GATE + "/scan-results" -> {
                request.requireMethod("POST");
                var body = request.body();
                String match = Json.text(body, "matchId", 40);
                if (!match.matches("[a-z0-9-]{1,40}")) {
                    throw Json.invalid("Choose a match at this gate.");
                }
                boolean offline = body.path("offline").asBoolean(false);
                String localOutcome = offline ? Json.text(body, "localOutcome", 24) : "ACCEPTED";
                if (!List.of("ACCEPTED", "INVALID", "ALTERED", "WRONG_MATCH", "REUSED").contains(localOutcome)) {
                    throw Json.invalid("Unknown offline scan outcome.");
                }
                return ApiRoute.ok(gates.scan(identity, Json.uuid(body, "scanId"),
                        Json.text(body, "ticketToken", 1500), match, offline, localOutcome));
            }
            default -> throw missing();
        }
    }

    private static ApiException missing() {
        return new ApiException(404, "NOT_FOUND", "Ticketing route not found.");
    }
}
