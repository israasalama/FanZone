CREATE TABLE IF NOT EXISTS booking_email_delivery (
    email_log_id CHAR(36) PRIMARY KEY,
    reservation_id CHAR(36) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    retry_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    FOREIGN KEY (email_log_id) REFERENCES email_log(id),
    INDEX (retry_at)
);
