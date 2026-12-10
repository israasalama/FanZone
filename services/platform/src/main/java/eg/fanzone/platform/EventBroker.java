package eg.fanzone.platform;

import com.rabbitmq.client.BuiltinExchangeType;
import com.rabbitmq.client.AMQP;
import com.rabbitmq.client.Channel;
import com.rabbitmq.client.Connection;
import com.rabbitmq.client.ConnectionFactory;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeoutException;

public final class EventBroker implements AutoCloseable {
    private static final String EVENTS = "fanzone.events";
    private static final String DEAD_LETTERS = "fanzone.dead-letters";
    private final Connection connection;

    EventBroker(String service, List<String> subscriptions) throws IOException, TimeoutException {
        ConnectionFactory factory = new ConnectionFactory();
        factory.setHost(Database.required("AMQP_HOST"));
        factory.setUsername(Database.required("AMQP_USER"));
        factory.setPassword(Database.required("AMQP_PASSWORD"));
        factory.setConnectionTimeout(3000);
        connection = factory.newConnection("fanzone-" + service);

        String queue = "fanzone." + service;
        try (Channel channel = connection.createChannel()) {
            channel.exchangeDeclare(EVENTS, BuiltinExchangeType.TOPIC, true);
            channel.exchangeDeclare(DEAD_LETTERS, BuiltinExchangeType.DIRECT, true);
            channel.queueDeclare(queue + ".dead", true, false, false, null);
            channel.queueBind(queue + ".dead", DEAD_LETTERS, queue);
            channel.queueDeclare(queue, true, false, false, Map.of(
                    "x-dead-letter-exchange", DEAD_LETTERS,
                    "x-dead-letter-routing-key", queue
            ));
            for (String topic : subscriptions) {
                channel.queueBind(queue, EVENTS, topic);
            }
        } catch (IOException | TimeoutException | RuntimeException error) {
            connection.abort();
            throw error;
        }
    }

    boolean isReady() {
        return connection.isOpen();
    }

    public void publish(String routingKey, byte[] payload) throws IOException, TimeoutException, InterruptedException {
        try (Channel channel = connection.createChannel()) {
            channel.confirmSelect();
            channel.basicPublish(EVENTS, routingKey, properties(Map.of()), payload);
            channel.waitForConfirmsOrDie(3000);
        }
    }

    public void consume(String service, Handler handler) throws IOException {
        String queue = "fanzone." + service;
        Channel channel = connection.createChannel();
        channel.basicQos(1);
        channel.confirmSelect();
        channel.basicConsume(queue, false, (tag, message) -> {
            long delivery = message.getEnvelope().getDeliveryTag();
            try {
                handler.receive(message.getBody());
            } catch (Exception failure) {
                Map<String, Object> headers = message.getProperties().getHeaders();
                int attempt = headers != null && headers.get("retryCount") instanceof Number count ? count.intValue() : 0;
                if (attempt >= 3) {
                    channel.basicReject(delivery, false);
                    return;
                }
                try {
                    channel.basicPublish("", queue, properties(Map.of("retryCount", attempt + 1)), message.getBody());
                    channel.waitForConfirmsOrDie(3000);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    channel.basicNack(delivery, false, true);
                    return;
                } catch (IOException | TimeoutException error) {
                    channel.basicNack(delivery, false, true);
                    return;
                }
            }
            channel.basicAck(delivery, false);
        }, tag -> {});
    }

    private static AMQP.BasicProperties properties(Map<String, Object> headers) {
        return new AMQP.BasicProperties.Builder().contentType("application/json").deliveryMode(2).headers(headers).build();
    }

    @FunctionalInterface
    public interface Handler {
        void receive(byte[] bytes) throws Exception;
    }

    @Override
    public void close() {
        connection.abort();
    }
}
