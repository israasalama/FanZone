package eg.fanzone.notification;

import eg.fanzone.platform.Database;
import eg.fanzone.platform.ServiceRuntime;
import jakarta.mail.AuthenticationFailedException;
import jakarta.mail.MessagingException;
import org.eclipse.angus.mail.util.MailConnectException;

import javax.net.ssl.SSLException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class NotificationService {
    public static void main(String[] args) throws Exception {
        SmtpDelivery smtp = SmtpDelivery.fromEnvironment();
        if (args.length == 1 && args[0].equals("--smtp-check")) {
            System.exit(checkSmtp(smtp));
            return;
        }
        Database database = Database.fromEnvironment();
        MailDeliveries mail = new MailDeliveries(database, smtp);
        ServiceRuntime.start("notification", database,
                List.of("booking.authorization-requested", "booking.authorization-decided", "booking.confirmed", "ticketing.issued"),
                Map.of(), Map.of("smtp", smtp::ready), broker -> {
                    database.migrate("/phase3.sql");
                    database.migrate("/phase4.sql");
                    broker.consume("notification", mail::receive);
                    System.getLogger(NotificationService.class.getName()).log(System.Logger.Level.INFO,
                            "Notification SMTP mode: {0}", smtp.mode());
                    var jobs = Executors.newSingleThreadScheduledExecutor(Thread.ofPlatform().name("notification-mail")
                            .daemon().factory());
                    jobs.scheduleWithFixedDelay(mail::sendPending, 0, 1, TimeUnit.SECONDS);
                });
    }

    private static int checkSmtp(SmtpDelivery smtp) {
        if (!smtp.mode().equals("gmail")) {
            System.err.println("SMTP check requires Gmail mode.");
            return 1;
        }
        System.out.println("Gmail configuration validated. Sender and App Password are present.");
        try {
            if (smtp.verifyGmailLogin()) {
                System.out.println("Gmail accepted authentication over verified STARTTLS on port 587 (SMTP 235).");
                return 0;
            }
            System.err.println("Gmail did not confirm authenticated STARTTLS.");
        } catch (AuthenticationFailedException error) {
            System.err.println("Gmail did not accept SMTP authentication.");
        } catch (MailConnectException error) {
            System.err.println("Java could not connect to smtp.gmail.com on port 587.");
        } catch (MessagingException error) {
            if (error.getCause() instanceof SSLException) {
                System.err.println("Gmail STARTTLS certificate or handshake verification failed.");
            } else {
                System.err.println("Gmail SMTP negotiation failed before authentication was confirmed.");
            }
        }
        return 1;
    }
}
