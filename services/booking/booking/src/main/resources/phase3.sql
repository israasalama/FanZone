CREATE TABLE IF NOT EXISTS checkout_attempt (
    reservation_id CHAR(36) PRIMARY KEY,
    payment_id CHAR(36) NOT NULL UNIQUE,
    original_expires_at DATETIME(6) NOT NULL,
    FOREIGN KEY (reservation_id) REFERENCES reservation(id)
);

CREATE TABLE IF NOT EXISTS processed_event (
    event_id CHAR(36) PRIMARY KEY,
    processed_at DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)
);
