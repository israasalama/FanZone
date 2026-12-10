package eg.fanzone.platform;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;

public record Database(String url, String username, String password) {
    public static Database fromEnvironment() {
        String host = System.getenv().getOrDefault("DB_HOST", "mysql");
        String schema = required("DB_NAME");
        String url = "jdbc:mysql://" + host + ":3306/" + schema
                + "?sslMode=DISABLED&allowPublicKeyRetrieval=true&connectionTimeZone=UTC"
                + "&connectTimeout=2000&socketTimeout=3000";
        return new Database(url, required("DB_USER"), required("DB_PASSWORD"));
    }

    public Connection open() throws SQLException {
        return DriverManager.getConnection(url, username, password);
    }

    public boolean isReady() {
        try (Connection connection = open()) {
            return connection.isValid(2);
        } catch (SQLException error) {
            return false;
        }
    }

    public void migrate() throws IOException, SQLException {
        migrate("/schema.sql");
    }

    public void migrate(String resource) throws IOException, SQLException {
        try (InputStream migration = Database.class.getResourceAsStream(resource)) {
            if (migration == null) {
                throw new IOException("Service migration " + resource + " is missing.");
            }
            String sql = new String(migration.readAllBytes(), StandardCharsets.UTF_8);
            try (Connection connection = open(); Statement statement = connection.createStatement()) {
                for (String command : sql.split(";")) {
                    if (!command.isBlank()) {
                        statement.execute(command);
                    }
                }
            }
        }
    }

    public <T> T transaction(Sql.Work<T> work) throws SQLException {
        try (Connection connection = open()) {
            connection.setTransactionIsolation(Connection.TRANSACTION_READ_COMMITTED);
            connection.setAutoCommit(false);
            try {
                T result = work.run(connection);
                connection.commit();
                return result;
            } catch (SQLException | RuntimeException failure) {
                try {
                    connection.rollback();
                } catch (SQLException rollback) {
                    failure.addSuppressed(rollback);
                }
                throw failure;
            }
        }
    }

    public static String required(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) {
            throw new IllegalStateException("Missing configuration variable " + name);
        }
        return value;
    }
}
