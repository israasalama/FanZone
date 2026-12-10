package eg.fanzone.notification;

import jakarta.mail.MessagingException;
import jakarta.mail.Session;
import jakarta.mail.Transport;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import org.eclipse.angus.mail.smtp.SMTPTransport;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.StringReader;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;

final class SmtpDelivery {
    private static final String GMAIL_HOST = "smtp.gmail.com";
    private final Session session;
    private final boolean gmail;
    private final String sender;
    private final String password;

    SmtpDelivery(Properties config) {
        String mode = config.getProperty("EMAIL_MODE", "mailpit").strip();
        if (!mode.equals("mailpit") && !mode.equals("gmail")) {
            throw new IllegalArgumentException("EMAIL_MODE must be mailpit or gmail.");
        }
        gmail = mode.equals("gmail");
        String username = config.getProperty("SMTP_USERNAME", "").strip();
        password = gmail ? config.getProperty("SMTP_PASSWORD", "").replace(" ", "").strip() : "";
        if (gmail && (!GMAIL_HOST.equals(config.getProperty("SMTP_HOST", "").strip())
                || !"587".equals(config.getProperty("SMTP_PORT", "").strip())
                || !"true".equals(config.getProperty("SMTP_STARTTLS", "").strip())
                || username.isBlank() || password.isBlank())) {
            throw new IllegalArgumentException("Gmail mode requires the private sender credentials and STARTTLS on port 587.");
        }
        sender = gmail ? mailbox(username) : "tickets@fanzone.test";

        Properties mail = new Properties();
        mail.setProperty("mail.smtp.host", gmail ? GMAIL_HOST : "mailpit");
        mail.setProperty("mail.smtp.port", gmail ? "587" : "1025");
        mail.setProperty("mail.smtp.auth", Boolean.toString(gmail));
        mail.setProperty("mail.smtp.starttls.enable", Boolean.toString(gmail));
        mail.setProperty("mail.smtp.starttls.required", Boolean.toString(gmail));
        mail.setProperty("mail.smtp.ssl.checkserveridentity", Boolean.toString(gmail));
        mail.setProperty("mail.smtp.connectiontimeout", gmail ? "10000" : "2500");
        mail.setProperty("mail.smtp.timeout", gmail ? "15000" : "2500");
        mail.setProperty("mail.smtp.writetimeout", gmail ? "15000" : "2500");
        session = Session.getInstance(mail);
        session.setDebug(false);
    }

    private static String mailbox(String username) {
        // A consumer Gmail username identifies the same mailbox with or without its domain.
        if (username.length() >= 6 && username.length() <= 30
                && username.matches("[A-Za-z0-9]+(?:\\.[A-Za-z0-9]+)*")) {
            username += "@gmail.com";
        }
        try {
            var address = new InternetAddress(username, true);
            address.validate();
            if (!address.isGroup()) return address.getAddress();
        } catch (AddressException error) {
            // Only report known reasons. Never log the exception or its address reference.
        }
        throw new IllegalArgumentException("SMTP_USERNAME must be a Gmail username or one full sender email address.");
    }

    static SmtpDelivery fromEnvironment() {
        Properties config = new Properties();
        String path = System.getenv("FANZONE_EMAIL_CONFIG");
        if (path != null && !path.isBlank()) {
            try {
                String contents = Files.readString(Path.of(path), StandardCharsets.UTF_8);
                config.load(new StringReader(contents.startsWith("\uFEFF") ? contents.substring(1) : contents));
            } catch (IOException | IllegalArgumentException error) {
                throw new IllegalStateException("The private SMTP configuration could not be read.");
            }
        }
        return new SmtpDelivery(config);
    }

    String mode() {
        return gmail ? "gmail" : "mailpit";
    }

    MimeMessage message(String recipient, String deliveryId) throws MessagingException, IOException {
        var address = new InternetAddress(recipient, true);
        address.validate();
        MimeMessage message = new MimeMessage(session) {
            @Override
            protected void updateMessageID() throws MessagingException {
                setHeader("Message-ID", "<" + deliveryId + "@fanzone.test>");
            }
        };
        message.setFrom(new InternetAddress(sender, "FanZone", StandardCharsets.UTF_8.name()));
        message.setRecipient(MimeMessage.RecipientType.TO, address);
        return message;
    }

    void send(MimeMessage message) throws MessagingException {
        message.saveChanges();
        try (var transport = session.getTransport("smtp")) {
            connect(transport);
            transport.sendMessage(message, message.getAllRecipients());
        }
    }

    boolean verifyGmailLogin() throws MessagingException {
        try (var transport = (SMTPTransport) session.getTransport("smtp")) {
            connect(transport);
            return transport.isSSL() && transport.getLastReturnCode() == 235;
        }
    }

    private void connect(Transport transport) throws MessagingException {
        if (gmail) {
            transport.connect(GMAIL_HOST, 587, sender, password);
        } else {
            transport.connect();
        }
    }

    boolean ready() {
        // Gmail reachability/authentication is evaluated by delivery, without exposing the secret to a health probe.
        if (gmail) return true;
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("mailpit", 1025), 1500);
            socket.setSoTimeout(1500);
            var input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            String greeting = input.readLine();
            return greeting != null && greeting.startsWith("220 ");
        } catch (IOException error) {
            return false;
        }
    }
}
