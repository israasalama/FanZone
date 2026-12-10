CREATE TABLE IF NOT EXISTS ticket (
    id CHAR(36) PRIMARY KEY,
    reservation_item_id CHAR(36) NOT NULL UNIQUE,
    holder_id CHAR(36) NOT NULL,
    match_id VARCHAR(40) NOT NULL,
    qr_signature VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL,
    issued_at DATETIME(6) NOT NULL
);
