package eg.fanzone.platform;

import java.io.IOException;
import java.sql.SQLException;

@FunctionalInterface
public interface ApiRoute {
    Response handle(ApiRequest request) throws SQLException, IOException;

    static Response ok(Object body) {
        return new Response(200, body);
    }

    static Response created(Object body) {
        return new Response(201, body);
    }

    record Response(int status, Object body) {}
}
