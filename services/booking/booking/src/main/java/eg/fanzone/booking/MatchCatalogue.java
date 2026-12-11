package eg.fanzone.booking;

import eg.fanzone.platform.Database;

import java.math.BigDecimal;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;

final class MatchCatalogue {
    private static final String PUBLISHED = """
            SELECT m.id, m.home_team, m.away_team, m.kickoff_at, m.release_at, m.published_at, m.epfca_ref,
                   s.id AS stadium_id, s.name AS stadium_name, s.location, s.capacity AS stadium_capacity,
                   c.id AS category_id, c.stand_key, c.name AS category_name, c.price_egp, c.remaining,
                   c.capacity AS category_capacity
            FROM match_fixture m
            JOIN stadium s ON s.id = m.stadium_id
            LEFT JOIN ticket_category c ON c.match_id = m.id
            WHERE 1=1
            """;
    private static final String SORT = " ORDER BY m.kickoff_at, m.id, c.sort_order, c.id";
    private final Database database;

    MatchCatalogue(Database database) {
        this.database = database;
    }

    List<Match> findPublished(String matchId) throws SQLException {
        return find(matchId, false);
    }

    List<Match> findAll() throws SQLException {
        return find(null, true);
    }

    private List<Match> find(String matchId, boolean includeUnpublished) throws SQLException {
        String scope = includeUnpublished ? "" : " AND m.published_at <= UTC_TIMESTAMP(6) AND m.kickoff_at > UTC_TIMESTAMP(6)";
        String sql = PUBLISHED + scope + (matchId == null ? "" : " AND m.id = ?") + SORT;
        var matches = new LinkedHashMap<String, Match>();
        Instant now = Instant.now();
        try (var connection = database.open(); PreparedStatement query = connection.prepareStatement(sql)) {
            if (matchId != null) {
                query.setString(1, matchId);
            }
            try (ResultSet rows = query.executeQuery()) {
                while (rows.next()) {
                    String id = rows.getString("id");
                    Match match = matches.get(id);
                    if (match == null) {
                        match = readMatch(rows, id, now);
                        matches.put(id, match);
                    }
                    String categoryId = rows.getString("category_id");
                    if (categoryId != null) {
                        match.categories().add(new Category(categoryId, rows.getString("stand_key"),
                                rows.getString("category_name"), rows.getBigDecimal("price_egp"),
                                rows.getInt("remaining"), rows.getInt("category_capacity")));
                    }
                }
            }
        }
        return new ArrayList<>(matches.values());
    }

    private static Match readMatch(ResultSet row, String id, Instant now) throws SQLException {
        Instant kickoff = row.getObject("kickoff_at", LocalDateTime.class).toInstant(ZoneOffset.UTC);
        Instant release = row.getObject("release_at", LocalDateTime.class).toInstant(ZoneOffset.UTC);
        Instant published = row.getObject("published_at", LocalDateTime.class).toInstant(ZoneOffset.UTC);
        boolean salesOpen = !now.isBefore(release) && !now.isBefore(published) && now.isBefore(kickoff);
        Stadium stadium = new Stadium(row.getString("stadium_id"), row.getString("stadium_name"),
                row.getString("location"), row.getInt("stadium_capacity"));
        return new Match(id, row.getString("home_team"), row.getString("away_team"), kickoff.toString(),
                release.toString(), published.toString(), row.getString("epfca_ref"), salesOpen, stadium, new ArrayList<>());
    }

    record Stadium(String id, String name, String location, int capacity) {}
    record Category(String id, String standKey, String name, BigDecimal priceEgp, int remaining, int capacity) {}
    record Match(String id, String homeTeam, String awayTeam, String kickoffAt, String releaseAt, String publishedAt,
                 String sourceRef, boolean salesOpen,
                 Stadium stadium, List<Category> categories) {}
}
