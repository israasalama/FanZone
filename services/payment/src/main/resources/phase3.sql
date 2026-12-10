ALTER TABLE payment MODIFY COLUMN amount_egp DECIMAL(14,2) NOT NULL;

CREATE TABLE IF NOT EXISTS payment_context (
    payment_id CHAR(36) PRIMARY KEY,
    reservation_id CHAR(36) NOT NULL UNIQUE,
    buyer_id CHAR(36) NOT NULL,
    original_expires_at DATETIME(6) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    FOREIGN KEY (payment_id) REFERENCES payment(id)
);

CREATE TABLE IF NOT EXISTS gateway_control (
    id INT PRIMARY KEY,
    available BOOLEAN NOT NULL,
    changed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
);

INSERT INTO gateway_control (id, available) VALUES (1, TRUE)
ON DUPLICATE KEY UPDATE id=gateway_control.id;

CREATE TABLE IF NOT EXISTS gateway_secret (
    id INT PRIMARY KEY,
    signing_key VARBINARY(32) NOT NULL
);

CREATE TABLE IF NOT EXISTS gateway_session (
    payment_id CHAR(36) PRIMARY KEY,
    outcome VARCHAR(24) NOT NULL,
    resolve_at DATETIME(6),
    FOREIGN KEY (payment_id) REFERENCES payment(id)
);

CREATE TABLE IF NOT EXISTS gateway_delivery (
    delivery_id CHAR(36) PRIMARY KEY,
    payment_id CHAR(36) NOT NULL,
    outcome VARCHAR(24) NOT NULL,
    send_at DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
    delivered_at DATETIME(6),
    FOREIGN KEY (payment_id) REFERENCES payment(id),
    INDEX (delivered_at,send_at)
);

CREATE TABLE IF NOT EXISTS gateway_receipt (
    delivery_id CHAR(36) PRIMARY KEY,
    payment_id CHAR(36) NOT NULL,
    received_at DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6),
    deliveries INT NOT NULL DEFAULT 1,
    FOREIGN KEY (payment_id) REFERENCES payment(id)
);

CREATE TABLE IF NOT EXISTS outbox_event (
    event_id CHAR(36) PRIMARY KEY,
    event_type VARCHAR(60) NOT NULL,
    routing_key VARCHAR(80) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    payload JSON NOT NULL,
    occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    sent_at DATETIME(6),
    INDEX (sent_at,occurred_at)
);

CREATE TABLE IF NOT EXISTS processed_event (
    event_id CHAR(36) PRIMARY KEY,
    processed_at DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)
);
