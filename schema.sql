CREATE TABLE IF NOT EXISTS stadium (
    id VARCHAR(40) PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    location VARCHAR(100) NOT NULL,
    capacity INT NOT NULL CHECK (capacity > 0)
);

CREATE TABLE IF NOT EXISTS match_fixture (
    id VARCHAR(40) PRIMARY KEY,
    stadium_id VARCHAR(40) NOT NULL,
    home_team VARCHAR(100) NOT NULL,
    away_team VARCHAR(100) NOT NULL,
    kickoff_at DATETIME NOT NULL,
    release_at DATETIME NOT NULL,
    published_at DATETIME NOT NULL,
    epfca_ref VARCHAR(80) NOT NULL UNIQUE,
    FOREIGN KEY (stadium_id) REFERENCES stadium(id),
    CHECK (published_at <= release_at AND release_at < kickoff_at)
);

CREATE TABLE IF NOT EXISTS ticket_category (
    id VARCHAR(40) PRIMARY KEY,
    match_id VARCHAR(40) NOT NULL,
    stand_key VARCHAR(24) NOT NULL,
    name VARCHAR(100) NOT NULL,
    price_egp DECIMAL(10,2) NOT NULL CHECK (price_egp >= 0),
    capacity INT NOT NULL CHECK (capacity > 0),
    remaining INT NOT NULL,
    sort_order INT NOT NULL,
    FOREIGN KEY (match_id) REFERENCES match_fixture(id),
    UNIQUE (match_id, stand_key),
    CHECK (remaining BETWEEN 0 AND capacity)
);

CREATE TABLE IF NOT EXISTS reservation (
    id CHAR(36) PRIMARY KEY,
    buyer_id CHAR(36) NOT NULL,
    buyer_name VARCHAR(150) NOT NULL,
    match_id VARCHAR(40) NOT NULL,
    category_id VARCHAR(40) NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    total_amount_egp DECIMAL(14,2) NOT NULL,
    status VARCHAR(24) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    FOREIGN KEY (match_id) REFERENCES match_fixture(id),
    FOREIGN KEY (category_id) REFERENCES ticket_category(id),
    INDEX (status, expires_at),
    INDEX (buyer_id, created_at)
);

CREATE TABLE IF NOT EXISTS reservation_item (
    id CHAR(36) PRIMARY KEY,
    reservation_id CHAR(36) NOT NULL,
    holder_id CHAR(36) NOT NULL,
    holder_name VARCHAR(150) NOT NULL,
    unit_price_egp DECIMAL(10,2) NOT NULL,
    FOREIGN KEY (reservation_id) REFERENCES reservation(id),
    UNIQUE (reservation_id, holder_id)
);

CREATE TABLE IF NOT EXISTS holder_allocation (
    match_id VARCHAR(40) NOT NULL,
    holder_id CHAR(36) NOT NULL,
    reservation_id CHAR(36) NOT NULL,
    reservation_item_id CHAR(36) NOT NULL UNIQUE,
    PRIMARY KEY (match_id, holder_id),
    FOREIGN KEY (match_id) REFERENCES match_fixture(id),
    FOREIGN KEY (reservation_id) REFERENCES reservation(id),
    FOREIGN KEY (reservation_item_id) REFERENCES reservation_item(id)
);

CREATE TABLE IF NOT EXISTS authorization (
    id CHAR(36) PRIMARY KEY,
    reservation_item_id CHAR(36) NOT NULL UNIQUE,
    friend_id CHAR(36) NOT NULL,
    status VARCHAR(16) NOT NULL,
    requested_at DATETIME(6) NOT NULL,
    decided_at DATETIME(6),
    FOREIGN KEY (reservation_item_id) REFERENCES reservation_item(id),
    INDEX (friend_id, requested_at)
);

CREATE TABLE IF NOT EXISTS booking_audit (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    actor_id CHAR(36),
    action VARCHAR(55) NOT NULL,
    resource_id VARCHAR(40),
    outcome VARCHAR(20) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
);

CREATE TABLE IF NOT EXISTS outbox_event (
    event_id CHAR(36) PRIMARY KEY,
    event_type VARCHAR(60) NOT NULL,
    routing_key VARCHAR(80) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    payload JSON NOT NULL,
    occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    sent_at DATETIME(6),
    INDEX (sent_at, occurred_at)
);
