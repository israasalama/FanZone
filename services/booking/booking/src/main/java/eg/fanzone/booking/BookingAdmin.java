package eg.fanzone.booking;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.Database;
import eg.fanzone.platform.Json;
import eg.fanzone.platform.Sql;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class BookingAdmin {
    private static final Set<String> STANDS = Set.of("west", "east", "north", "south");
    private final Database database;

    BookingAdmin(Database database) {
        this.database = database;
    }

    List<Stadium> stadiums() throws SQLException {
        try (Connection connection = database.open()) {
            return Sql.rows(connection, "SELECT id,name,location,capacity FROM stadium ORDER BY name,id",
                    row -> new Stadium(row.getString("id"), row.getString("name"), row.getString("location"),
                            row.getInt("capacity")));
        }
    }

    Stadium saveStadium(String id, JsonNode body, String actor, String correlation) throws SQLException {
        Stadium stadium = new Stadium(id == null ? BookingRules.newId() : id,
                Json.text(body, "name", 100), Json.text(body, "location", 100), Json.positiveInt(body, "capacity"));
        return database.transaction(connection -> {
            if (id == null) {
                Sql.update(connection, "INSERT INTO stadium (id,name,location,capacity) VALUES (?,?,?,?)",
                        stadium.id(), stadium.name(), stadium.location(), stadium.capacity());
            } else {
                if (stadiumCapacity(connection, id, "FOR UPDATE") == null) {
                    throw BookingRules.missing("Stadium");
                }
                Long maximum = Sql.one(connection, """
                        SELECT COALESCE(MAX(t.total),0) FROM (SELECT SUM(c.capacity) AS total
                        FROM match_fixture m JOIN ticket_category c ON c.match_id=m.id
                        WHERE m.stadium_id=? GROUP BY m.id) t
                        """, row -> row.getLong(1), id);
                if (stadium.capacity() < maximum) {
                    throw BookingRules.conflict("CAPACITY_IN_USE", "The stadium capacity is below a match's category total.");
                }
                Sql.update(connection, "UPDATE stadium SET name=?,location=?,capacity=? WHERE id=?",
                        stadium.name(), stadium.location(), stadium.capacity(), id);
            }
            BookingRules.audit(connection, actor, id == null ? "STADIUM_CREATED" : "STADIUM_UPDATED",
                    stadium.id(), "OK", correlation);
            return stadium;
        });
    }

    Map<String, String> saveMatch(String id, JsonNode body, String actor, String correlation) throws SQLException {
        String matchId = id == null ? BookingRules.newId() : id;
        MatchInput match = new MatchInput(BookingRules.id(Json.text(body, "stadiumId", 40)),
                Json.text(body, "homeTeam", 100), Json.text(body, "awayTeam", 100),
                Json.instant(body, "kickoffAt"), Json.instant(body, "releaseAt"), Json.instant(body, "publishedAt"));
        return database.transaction(connection -> {
            persistMatch(connection, matchId, match, id == null);
            BookingRules.audit(connection, actor, id == null ? "MATCH_CREATED" : "MATCH_UPDATED", matchId, "OK", correlation);
            return Map.of("id", matchId);
        });
    }

    Map<String, String> saveCategory(String id, JsonNode body, String actor, String correlation) throws SQLException {
        CategoryInput category = category(body);
        String categoryId = id == null ? BookingRules.newId() : id;
        return database.transaction(connection -> {
            persistCategory(connection, categoryId, category, id == null);
            BookingRules.audit(connection, actor, id == null ? "CATEGORY_CREATED" : "CATEGORY_UPDATED",
                    categoryId, "OK", correlation);
            return Map.of("id", categoryId);
        });
    }

    private static void persistMatch(Connection connection, String id, MatchInput match, boolean create)
            throws SQLException {
        BookingRules.releaseSchedule(match.published(), match.release(), match.kickoff());
        String previousStadium = create ? null : lockMatch(connection, id);
        Integer capacity = stadiumCapacity(connection, match.stadiumId(), "FOR SHARE");
        if (capacity == null) {
            throw BookingRules.missing("Stadium");
        }
        if (categoryTotal(connection, id) > capacity) {
            throw BookingRules.conflict("STADIUM_CAPACITY", "The match's categories exceed the stadium capacity.");
        }
        if (create) {
            Sql.update(connection, """
                    INSERT INTO match_fixture (id,stadium_id,home_team,away_team,kickoff_at,release_at,published_at,epfca_ref)
                    VALUES (?,?,?,?,?,?,?,?)
                    """, id, match.stadiumId(), match.home(), match.away(), match.kickoff(), match.release(),
                    match.published(), "manual-" + id);
        } else {
            if (!previousStadium.equals(match.stadiumId())) {
                Long allocated = Sql.one(connection, "SELECT COALESCE(SUM(capacity-remaining),0) FROM ticket_category WHERE match_id=?",
                        row -> row.getLong(1), id);
                if (allocated > 0) {
                    throw BookingRules.conflict("VENUE_IN_USE", "The match already has allocated inventory at its current venue.");
                }
            }
            Sql.update(connection, """
                    UPDATE match_fixture SET stadium_id=?,home_team=?,away_team=?,kickoff_at=?,release_at=?,published_at=?
                    WHERE id=?
                    """, match.stadiumId(), match.home(), match.away(), match.kickoff(), match.release(), match.published(), id);
        }
    }

    private static void persistCategory(Connection connection, String id, CategoryInput category, boolean create)
            throws SQLException {
        String stadium = lockMatch(connection, category.matchId());
        Integer stadiumCapacity = stadiumCapacity(connection, stadium, "FOR SHARE");
        CategoryStock existing = create ? new CategoryStock(0, 0) : Sql.one(connection, """
                SELECT capacity,remaining FROM ticket_category WHERE id=? AND match_id=? FOR UPDATE
                """, row -> new CategoryStock(row.getInt("capacity"), row.getInt("remaining")), id, category.matchId());
        if (existing == null) {
            throw BookingRules.missing("Category in this match");
        }
        if (categoryTotal(connection, category.matchId()) - existing.capacity() + category.capacity() > stadiumCapacity) {
            throw BookingRules.conflict("STADIUM_CAPACITY", "The categories would exceed the stadium capacity.");
        }
        int allocated = existing.capacity() - existing.remaining();
        if (category.capacity() < allocated) {
            throw BookingRules.conflict("CAPACITY_IN_USE", "Capacity cannot be lower than the allocated tickets.");
        }
        try {
            if (create) {
                Sql.update(connection, """
                        INSERT INTO ticket_category (id,match_id,stand_key,name,price_egp,capacity,remaining,sort_order)
                        VALUES (?,?,?,?,?,?,?,?)
                        """, id, category.matchId(), category.stand(), category.name(), category.price(),
                        category.capacity(), category.capacity(), sortOrder(category.stand()));
            } else {
                Sql.update(connection, """
                        UPDATE ticket_category SET stand_key=?,name=?,price_egp=?,capacity=?,remaining=?,sort_order=?
                        WHERE id=?
                        """, category.stand(), category.name(), category.price(), category.capacity(),
                        category.capacity() - allocated, sortOrder(category.stand()), id);
            }
        } catch (SQLException error) {
            if (Sql.duplicate(error)) {
                throw BookingRules.conflict("STAND_IN_USE", "This match already has a category mapped to that stand.");
            }
            throw error;
        }
    }

    private static CategoryInput category(JsonNode body) {
        String stand = Json.text(body, "standKey", 24);
        if (!STANDS.contains(stand)) {
            throw Json.invalid("Choose a mapped stadium stand.");
        }
        return new CategoryInput(BookingRules.id(Json.text(body, "matchId", 40)), stand, Json.text(body, "name", 100),
                Json.money(body, "priceEgp"), Json.positiveInt(body, "capacity"));
    }

    private static int sortOrder(String stand) {
        return List.of("west", "east", "north", "south").indexOf(stand) + 1;
    }

    private static String lockMatch(Connection connection, String id) throws SQLException {
        String stadium = Sql.one(connection, "SELECT stadium_id FROM match_fixture WHERE id=? FOR UPDATE",
                row -> row.getString(1), id);
        if (stadium == null) {
            throw BookingRules.missing("Match");
        }
        return stadium;
    }

    private static Integer stadiumCapacity(Connection connection, String id, String lock) throws SQLException {
        return Sql.one(connection, "SELECT capacity FROM stadium WHERE id=? " + lock, row -> row.getInt(1), id);
    }

    private static long categoryTotal(Connection connection, String match) throws SQLException {
        return Sql.one(connection, "SELECT COALESCE(SUM(capacity),0) FROM ticket_category WHERE match_id=?",
                row -> row.getLong(1), match);
    }

    record Stadium(String id, String name, String location, int capacity) {}
    private record MatchInput(String stadiumId, String home, String away, Instant kickoff, Instant release, Instant published) {}
    private record CategoryInput(String matchId, String stand, String name, BigDecimal price, int capacity) {}
    private record CategoryStock(int capacity, int remaining) {}
}
