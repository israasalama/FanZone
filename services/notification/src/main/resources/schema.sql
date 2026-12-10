CREATE TABLE IF NOT EXISTS email_log (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    event_id CHAR(36) NOT NULL,
    email_type VARCHAR(40) NOT NULL,
    status VARCHAR(32) NOT NULL,
    sent_at DATETIME(6),
    UNIQUE (event_id, user_id, email_type)
);

CREATE TABLE IF NOT EXISTS email_delivery (
    email_log_id CHAR(36) PRIMARY KEY,
    authorization_id CHAR(36) NOT NULL,
    decision VARCHAR(16),
    correlation_id VARCHAR(80) NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    retry_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    FOREIGN KEY (email_log_id) REFERENCES email_log(id),
    INDEX (retry_at)
);
