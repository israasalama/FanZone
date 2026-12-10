CREATE TABLE IF NOT EXISTS fan_user (
    id CHAR(36) PRIMARY KEY,
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(254) NOT NULL UNIQUE,
    phone VARCHAR(30) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(24) NOT NULL,
    identity_type VARCHAR(20) NOT NULL,
    identity_hash BINARY(32) NOT NULL UNIQUE,
    marketing_consent BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS account_secret (
    id INT PRIMARY KEY,
    jwt_key VARBINARY(32) NOT NULL,
    identity_key VARBINARY(32) NOT NULL
);

CREATE TABLE IF NOT EXISTS account_identity (
    user_id CHAR(36) PRIMARY KEY,
    encrypted_number VARBINARY(64) NOT NULL,
    FOREIGN KEY (user_id) REFERENCES fan_user(id)
);

CREATE TABLE IF NOT EXISTS auth_session (
    id CHAR(36) PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    FOREIGN KEY (user_id) REFERENCES fan_user(id),
    INDEX (expires_at)
);

CREATE TABLE IF NOT EXISTS account_audit (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    actor_id CHAR(36),
    action VARCHAR(50) NOT NULL,
    outcome VARCHAR(20) NOT NULL,
    correlation_id VARCHAR(80) NOT NULL,
    occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
);
