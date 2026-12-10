package eg.fanzone.platform;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;

public final class ServiceRuntime {
    private ServiceRuntime() {}

    public static void start(String name, Database database, List<String> subscriptions, Map<String, ApiRoute> routes,
                             Map<String, BooleanSupplier> extraDependencies) throws Exception {
        start(name, database, subscriptions, routes, extraDependencies, broker -> {});
    }

    public static void start(String name, Database database, List<String> subscriptions, Map<String, ApiRoute> routes,
                             Map<String, BooleanSupplier> extraDependencies, Bootstrap initialize)
            throws Exception {
        database.migrate();
        Map<String, BooleanSupplier> checks = new LinkedHashMap<>();
        checks.put("mysql", database::isReady);
        EventBroker broker = subscriptions.isEmpty() ? null : new EventBroker(name, subscriptions);
        if (broker != null) {
            checks.put("rabbitmq", broker::isReady);
        }
        checks.putAll(extraDependencies);

        try {
            initialize.run(broker);
            ApiServer api = new ApiServer(name, checks, routes);
            Runtime.getRuntime().addShutdownHook(Thread.ofPlatform().unstarted(() -> {
                api.close();
                if (broker != null) {
                    broker.close();
                }
            }));
            api.start();
        } catch (Exception error) {
            if (broker != null) {
                broker.close();
            }
            throw error;
        }
        System.getLogger(ServiceRuntime.class.getName()).log(System.Logger.Level.INFO, name + " is listening on 8080.");
    }

    @FunctionalInterface
    public interface Bootstrap {
        void run(EventBroker broker) throws Exception;
    }
}
