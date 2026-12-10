CREATE DATABASE account_db CHARACTER SET utf8mb4;
CREATE DATABASE booking_db CHARACTER SET utf8mb4;
CREATE DATABASE payment_db CHARACTER SET utf8mb4;
CREATE DATABASE ticketing_db CHARACTER SET utf8mb4;
CREATE DATABASE notification_db CHARACTER SET utf8mb4;

CREATE USER 'account_app'@'%' IDENTIFIED BY 'fanzone-demo-account';
CREATE USER 'booking_app'@'%' IDENTIFIED BY 'fanzone-demo-booking';
CREATE USER 'payment_app'@'%' IDENTIFIED BY 'fanzone-demo-payment';
CREATE USER 'ticketing_app'@'%' IDENTIFIED BY 'fanzone-demo-ticketing';
CREATE USER 'notification_app'@'%' IDENTIFIED BY 'fanzone-demo-notification';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON account_db.* TO 'account_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON booking_db.* TO 'booking_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON payment_db.* TO 'payment_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON ticketing_db.* TO 'ticketing_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON notification_db.* TO 'notification_app'@'%';
