CREATE TABLE IF NOT EXISTS ticket_signing_key (
    id INT PRIMARY KEY,
    public_key VARBINARY(180) NOT NULL,
    private_key VARBINARY(220) NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_detail (
    ticket_id CHAR(36) PRIMARY KEY,
    reservation_id CHAR(36) NOT NULL,
    payment_id CHAR(36) NOT NULL,
    match_title VARCHAR(230) NOT NULL,
    venue VARCHAR(100) NOT NULL,
    category VARCHAR(100) NOT NULL,
    kickoff_at DATETIME(6) NOT NULL,
    FOREIGN KEY (ticket_id) REFERENCES ticket(id),
    INDEX (reservation_id)
);

CREATE TABLE IF NOT EXISTS scan_record (
    gate_id VARCHAR(20) NOT NULL,
    scan_id CHAR(36) NOT NULL,
    input_hash CHAR(64) NOT NULL,
    match_id VARCHAR(40) NOT NULL,
    ticket_id CHAR(36),
    outcome VARCHAR(28) NOT NULL,
    offline BOOLEAN NOT NULL,
    received_at DATETIME(6) NOT NULL,
    PRIMARY KEY (gate_id,scan_id),
    FOREIGN KEY (ticket_id) REFERENCES ticket(id),
    INDEX (ticket_id,outcome),
    INDEX (gate_id,received_at)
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
