package eg.fanzone.notification;

import jakarta.mail.Message;
import jakarta.mail.internet.InternetAddress;
import org.junit.jupiter.api.Test;

import java.util.Properties;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

final class SmtpDeliveryTest {
    @Test
    void mailpitModeIgnoresGmailSettings() throws Exception {
        var config = gmailSettings();
        config.setProperty("EMAIL_MODE", "mailpit");
        var message = new SmtpDelivery(config).message("fan@example.test", "local-job");
        assertEquals("mailpit", message.getSession().getProperty("mail.smtp.host"));
        assertEquals("1025", message.getSession().getProperty("mail.smtp.port"));
        assertEquals("false", message.getSession().getProperty("mail.smtp.auth"));
        assertEquals("false", message.getSession().getProperty("mail.smtp.starttls.enable"));
    }

    @Test
    void gmailModeRequiresAuthenticatedStartTls() throws Exception {
        var message = new SmtpDelivery(gmailSettings()).message("fan@example.test", "synthetic-job");
        var session = message.getSession();
        assertEquals("smtp.gmail.com", session.getProperty("mail.smtp.host"));
        assertEquals("587", session.getProperty("mail.smtp.port"));
        assertEquals("true", session.getProperty("mail.smtp.auth"));
        assertEquals("true", session.getProperty("mail.smtp.starttls.enable"));
        assertEquals("true", session.getProperty("mail.smtp.starttls.required"));
        assertEquals("true", session.getProperty("mail.smtp.ssl.checkserveridentity"));
        assertFalse(session.getDebug());
        assertEquals("fan@example.test", message.getRecipients(Message.RecipientType.TO)[0].toString());
        message.saveChanges();
        assertEquals("<synthetic-job@fanzone.test>", message.getMessageID());
    }

    @Test
    void gmailConfigurationRejectsMissingCredentialsAndInsecureOptions() {
        var config = gmailSettings();
        config.setProperty("SMTP_PASSWORD", "");
        assertThrows(IllegalArgumentException.class, () -> new SmtpDelivery(config));
        config.setProperty("SMTP_PASSWORD", "test-only-placeholder");
        config.setProperty("SMTP_STARTTLS", "false");
        assertThrows(IllegalArgumentException.class, () -> new SmtpDelivery(config));
    }

    @Test
    void gmailSenderDefaultsAnUnqualifiedGmailUsernameToGmailDotCom() throws Exception {
        var config = gmailSettings();
        config.setProperty("SMTP_USERNAME", "fanzone.demo123");
        var message = new SmtpDelivery(config).message("fan@example.test", "synthetic-job");
        assertEquals("fanzone.demo123@gmail.com", ((InternetAddress) message.getFrom()[0]).getAddress());
    }

    @Test
    void invalidGmailSenderIsReportedWithoutItsValue() {
        for (var username : new String[] {"incomplete-account", "first@example.test,second@example.test",
                "Group: sender@example.test;"}) {
            var config = gmailSettings();
            config.setProperty("SMTP_USERNAME", username);
            var error = assertThrows(IllegalArgumentException.class, () -> new SmtpDelivery(config));
            assertFalse(error.getMessage().contains(username));
        }
    }

    private static Properties gmailSettings() {
        var config = new Properties();
        config.setProperty("EMAIL_MODE", "gmail");
        config.setProperty("SMTP_HOST", "smtp.gmail.com");
        config.setProperty("SMTP_PORT", "587");
        config.setProperty("SMTP_STARTTLS", "true");
        config.setProperty("SMTP_USERNAME", "sender@example.test");
        config.setProperty("SMTP_PASSWORD", "test-only-placeholder");
        return config;
    }
}
