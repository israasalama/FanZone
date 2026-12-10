package eg.fanzone.notification;

import jakarta.activation.DataHandler;
import jakarta.mail.MessagingException;
import jakarta.mail.internet.MimeBodyPart;
import jakarta.mail.internet.MimeMessage;
import jakarta.mail.internet.MimeMultipart;
import jakarta.mail.util.ByteArrayDataSource;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.text.NumberFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

record PurchaseMail(String name, String match, String venue, Instant kickoff, String category, BigDecimal amount,
                    String bookingId, int quantity, String ticketId) {
    private static final String UTF8 = StandardCharsets.UTF_8.name();
    private static final DateTimeFormatter CAIRO = DateTimeFormatter.ofPattern("EEE, d MMM uuuu · HH:mm", Locale.ENGLISH)
            .withZone(ZoneId.of("Africa/Cairo"));

    String matchTime() {
        return CAIRO.format(kickoff) + " Cairo time";
    }

    String amountText() {
        NumberFormat money = NumberFormat.getNumberInstance(Locale.UK);
        money.setMinimumFractionDigits(2);
        money.setMaximumFractionDigits(2);
        return money.format(amount) + " EGP";
    }

    private String amountLabel() {
        return ticketId == null ? "Booking total" : "Ticket price";
    }

    void apply(MimeMessage message, byte[] qr) throws MessagingException, IOException {
        boolean ticket = ticketId != null;
        message.setSubject((ticket ? "FanZone ticket · " : "FanZone booking confirmed · ") + match, UTF8);
        var alternative = new MimeMultipart("alternative");
        var text = new MimeBodyPart();
        text.setText(plainBody(), UTF8);
        alternative.addBodyPart(text);
        var html = new MimeBodyPart();
        html.setContent(htmlBody(), "text/html; charset=UTF-8");
        alternative.addBodyPart(html);
        if (!ticket) {
            message.setContent(alternative);
            return;
        }
        var mixed = new MimeMultipart("mixed");
        var body = new MimeBodyPart();
        body.setContent(alternative);
        mixed.addBodyPart(body);
        var attachment = new MimeBodyPart();
        attachment.setDataHandler(new DataHandler(new ByteArrayDataSource(TicketPdf.create(this, qr), "application/pdf")));
        attachment.setFileName("fanzone-ticket.pdf");
        attachment.setDisposition(MimeBodyPart.ATTACHMENT);
        mixed.addBodyPart(attachment);
        message.setContent(mixed);
    }

    private String instructions() {
        return ticketId != null
                ? "Your individual PDF ticket is attached. Show its signed QR code at the gate. "
                  + "To view it online, sign in to My tickets from the local FanZone application."
                : "Each holder receives their own PDF ticket. Review the purchase in My bookings in the local FanZone application.";
    }

    private String plainBody() {
        return "FanZone — Booking confirmed\n\nHello " + name + ",\n\n" + match + "\n" +
                "Stadium: " + venue + "\nKickoff: " + matchTime() + "\nTicket category: " + category +
                "\n" + amountLabel() + ": " + amountText() + "\nBooking reference: " + bookingId +
                (ticketId == null ? "\nTickets: " + quantity : "\nTicket reference: " + ticketId) +
                "\n\n" + instructions() + "\n\nFanZone university demonstration";
    }

    private String htmlBody() {
        return """
                <!doctype html><html lang="en"><head><meta charset="UTF-8"><title>FanZone booking confirmed</title></head>
                <body style="margin:0;padding:24px 10px;background:#17171d;color:#18181f;font-family:Arial,sans-serif">
                <table role="presentation" cellspacing="0" cellpadding="0" width="100%%"
                  style="max-width:580px;margin:auto;border-collapse:collapse;background:#ffffff">
                <tr><td style="border-top:5px solid #ff435d;background:#19191f;color:#ffffff;padding:25px 26px">
                  <div style="font-weight:800;font-size:23px;letter-spacing:1px">FAN<span style="color:#ff526e">ZONE</span></div>
                  <p style="margin:18px 0 6px;font-size:12px;color:#ff8497;letter-spacing:2px">BOOKING CONFIRMED</p>
                  <h1 style="margin:0;font-size:26px;line-height:1.18">%s</h1>
                </td></tr>
                <tr><td style="padding:24px 26px">
                  <p style="margin:0 0 17px;font-size:16px">Hello <strong>%s</strong>, your booking is confirmed.</p>
                  <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
                    %s
                  </table>
                  <p style="margin:23px 0 0;background:#fff1f3;border-left:4px solid #c72844;padding:13px 16px;
                      font-size:14px;line-height:1.48">%s</p>
                </td></tr>
                <tr><td style="background:#19191f;color:#d7ced6;padding:16px 26px;font-size:12px">
                  FanZone university demonstration
                </td></tr></table></body></html>
                """.formatted(escape(match), escape(name),
                row("Stadium", venue) + row("Kickoff", matchTime()) + row("Ticket category", category)
                        + row(amountLabel(), amountText()) + row("Booking reference", bookingId)
                        + (ticketId == null ? row("Tickets", Integer.toString(quantity)) : row("Ticket reference", ticketId)),
                escape(instructions()));
    }

    private static String row(String label, String value) {
        return "<tr><td style=\"padding:8px 6px 8px 0;border-bottom:1px solid #ece8ec;color:#635c67;font-size:13px\">"
                + escape(label) + "</td><td style=\"padding:8px 0;border-bottom:1px solid #ece8ec;font-size:13px;overflow-wrap:anywhere\">"
                + escape(value) + "</td></tr>";
    }

    private static String escape(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&#39;");
    }
}
