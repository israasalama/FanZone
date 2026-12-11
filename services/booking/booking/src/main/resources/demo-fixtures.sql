INSERT INTO stadium (id, name, location, capacity)
VALUES
    ('cairo-international', 'Cairo International Stadium', 'Cairo, Egypt', 75000),
    ('air-defence', '30 June Stadium', 'New Cairo, Egypt', 30000),
    ('borg-el-arab', 'Borg El Arab Stadium', 'Alexandria, Egypt', 86000),
    ('arab-contractors', 'Arab Contractors Stadium', 'Cairo, Egypt', 35000),
    ('petrosport', 'Petrosport Stadium', 'New Cairo, Egypt', 16000),
    ('ghazl-el-mahalla', 'Ghazl El Mahalla Stadium', 'El Mahalla El Kubra, Egypt', 20000),
    ('suez', 'Suez Stadium', 'Suez, Egypt', 27000),
    ('khaled-bichara', 'Khaled Bichara Stadium', 'El Gouna, Egypt', 12000)
ON DUPLICATE KEY UPDATE id = stadium.id;

INSERT INTO match_fixture (id, stadium_id, home_team, away_team, kickoff_at, release_at, published_at, epfca_ref)
SELECT fixture.id, fixture.venue, fixture.home_team, fixture.away_team,
       TIMESTAMP(DATE_ADD(UTC_DATE(), INTERVAL fixture.kickoff_day DAY), fixture.kickoff_time),
       DATE_ADD(UTC_TIMESTAMP(), INTERVAL fixture.release_day DAY),
       DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY),
       CONCAT('academic-', fixture.id)
FROM (
    SELECT 'ahly-zamalek' AS id, 'cairo-international' AS venue, 'Al Ahly FC' AS home_team,
           'Zamalek SC' AS away_team, 7 AS kickoff_day, '18:00:00' AS kickoff_time, -1 AS release_day
    UNION ALL SELECT 'ahly-pyramids', 'air-defence', 'Al Ahly FC', 'Pyramids FC', 11, '17:30:00', -1
    UNION ALL SELECT 'pyramids-ceramica', 'air-defence', 'Pyramids FC', 'Cleopatra FC', 23, '15:00:00', 4
    UNION ALL SELECT 'ittihad-contractors', 'arab-contractors', 'Ittihad Alexandria SC', 'El Mokawloon SC', 8, '16:00:00', -1
    UNION ALL SELECT 'modern-bank', 'cairo-international', 'Modern Sport Club', 'Bank El Ahly', 14, '15:00:00', -1
    UNION ALL SELECT 'masry-smouha', 'borg-el-arab', 'El Masry SC', 'Smouha SC', 9, '17:00:00', -1
    UNION ALL SELECT 'zed-enppi', 'petrosport', 'Zed FC', 'El Sharkia Enppi FC', 16, '18:00:00', -1
    UNION ALL SELECT 'mahalla-petrojet', 'ghazl-el-mahalla', 'Ghazl El Mahalla', 'Suez Petrojet FC', 22, '16:00:00', 3
    UNION ALL SELECT 'gaish-degla', 'arab-contractors', 'Tala''ea El Gaish', 'Wadi Degla FC', 17, '16:30:00', -1
    UNION ALL SELECT 'qanah-asyut', 'suez', 'Qanah FC', 'Petrol Asyut', 19, '15:30:00', -1
    UNION ALL SELECT 'gouna-abou-qir', 'khaled-bichara', 'El Gouna FC', 'Abo Qir Fertilizers', 21, '17:00:00', 2
) AS fixture
ON DUPLICATE KEY UPDATE id = match_fixture.id;

INSERT INTO ticket_category (id, match_id, stand_key, name, price_egp, capacity, remaining, sort_order)
SELECT CONCAT(m.id, '-', stand.stand_key), m.id, stand.stand_key, stand.name,
       CASE m.id WHEN 'ahly-zamalek' THEN stand.price
                 WHEN 'ahly-pyramids' THEN ROUND(stand.price * 0.8)
                 ELSE ROUND(stand.price * 0.5) END,
       FLOOR(s.capacity * stand.share),
       CASE WHEN m.id = 'masry-smouha' OR (m.id = 'ahly-zamalek' AND stand.stand_key = 'south')
            THEN 0 ELSE FLOOR(s.capacity * stand.share) END,
       stand.sort_order
FROM match_fixture m
JOIN stadium s ON s.id = m.stadium_id
CROSS JOIN (
    SELECT 'west' AS stand_key, 'West Stand' AS name, 950 AS price, 0.20 AS share, 1 AS sort_order
    UNION ALL SELECT 'east', 'East Stand', 650, 0.22, 2
    UNION ALL SELECT 'north', 'North End', 350, 0.18, 3
    UNION ALL SELECT 'south', 'South End', 350, 0.18, 4
) AS stand
WHERE m.epfca_ref = CONCAT('academic-', m.id)
ON DUPLICATE KEY UPDATE id = ticket_category.id;
