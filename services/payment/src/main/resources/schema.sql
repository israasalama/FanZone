CREATE TABLE IF NOT EXISTS payment (
    id CHAR(36) PRIMARY KEY,
    reservation_id CHAR(36) NOT NULL,
    amount_egp DECIMAL(10,2) NOT NULL CHECK (amount_egp >= 0),
    status VARCHAR(32) NOT NULL,
    gateway_ref VARCHAR(100) UNIQUE,
    idempotency_key VARCHAR(120) NOT NULL UNIQUE,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL
);
