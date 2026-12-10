package eg.fanzone.notification;

import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDFont;
import org.apache.pdfbox.pdmodel.font.PDType0Font;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;

import java.awt.Color;
import java.io.ByteArrayOutputStream;
import java.io.IOException;

final class TicketPdf {
    private static final Color INK = new Color(24, 24, 31);
    private static final Color RED = new Color(198, 44, 68);
    private static final Color MUTED = new Color(99, 91, 103);
    private static final Color LIGHT = new Color(248, 242, 244);

    private TicketPdf() {}

    static byte[] create(PurchaseMail mail, byte[] qr) throws IOException {
        try (var document = new PDDocument(); var result = new ByteArrayOutputStream();
             var fontSource = TicketPdf.class.getResourceAsStream("/org/apache/pdfbox/resources/ttf/LiberationSans-Regular.ttf")) {
            if (fontSource == null) throw new IOException("Packaged PDF font unavailable.");
            var page = new PDPage(new PDRectangle(420, 620));
            document.addPage(page);
            document.getDocumentInformation().setTitle("FanZone football e-ticket");
            var body = PDType0Font.load(document, fontSource);
            var bold = new PDType1Font(Standard14Fonts.FontName.HELVETICA_BOLD);
            var image = PDImageXObject.createFromByteArray(document, qr, "signed-qr");
            image.setInterpolate(false);
            try (var out = new PDPageContentStream(document, page)) {
                box(out, INK, 0, 494, 420, 126);
                box(out, RED, 0, 613, 420, 7);
                label(out, bold, Color.WHITE, 26, 575, 22, 200, "FANZONE");
                label(out, bold, new Color(255, 137, 155), 26, 543, 10, 364, "FOOTBALL E-TICKET    /    ADMIT ONE");
                label(out, body, Color.WHITE, 26, 513, 24, 368, mail.match());
                detail(out, bold, body, 26, 472, 368, "TICKET HOLDER", mail.name());
                detail(out, bold, body, 26, 420, 368, "STADIUM", mail.venue());
                detail(out, bold, body, 26, 370, 368, "MATCH KICKOFF", mail.matchTime());
                detail(out, bold, body, 26, 321, 200, "TICKET CATEGORY", mail.category());
                detail(out, bold, body, 240, 321, 148, "TICKET PRICE", mail.amountText());
                box(out, LIGHT, 0, 35, 420, 241);
                out.setStrokingColor(new Color(207, 192, 199));
                out.setLineDashPattern(new float[]{4, 3}, 0);
                out.moveTo(26, 275);
                out.lineTo(394, 275);
                out.stroke();
                detail(out, bold, body, 26, 247, 180, "TICKET REFERENCE", mail.ticketId());
                detail(out, bold, body, 26, 196, 180, "BOOKING REFERENCE", mail.bookingId());
                label(out, bold, RED, 26, 144, 10, 180, "ENTRY INSTRUCTIONS");
                label(out, body, INK, 26, 126, 11, 182, "Present the signed QR code");
                label(out, body, INK, 26, 109, 11, 182, "at the gate with this ticket.");
                box(out, Color.WHITE, 215, 68, 179, 179);
                out.drawImage(image, 221, 74, 167, 167);
                label(out, bold, MUTED, 246, 54, 9, 148, "SIGNED ENTRY QR");
                label(out, body, MUTED, 26, 16, 8, 370, "FanZone university demonstration");
            }
            document.save(result);
            return result.toByteArray();
        }
    }

    private static void detail(PDPageContentStream out, PDFont bold, PDFont body, float x, float y, float width,
                               String heading, String value) throws IOException {
        label(out, bold, RED, x, y, 9, width, heading);
        label(out, body, INK, x, y - 19, 15, width, value);
    }

    private static void box(PDPageContentStream out, Color color, float x, float y, float width, float height) throws IOException {
        out.setNonStrokingColor(color);
        out.addRect(x, y, width, height);
        out.fill();
    }

    private static void label(PDPageContentStream out, PDFont font, Color color, float x, float y, float size,
                              float maxWidth, String text) throws IOException {
        String printable = encodable(font, text);
        float widthAtSize = font.getStringWidth(printable) * size / 1000f;
        float fitted = widthAtSize > maxWidth ? size * maxWidth / widthAtSize : size;
        out.beginText();
        out.setNonStrokingColor(color);
        out.setFont(font, fitted);
        out.newLineAtOffset(x, y);
        out.showText(printable);
        out.endText();
    }

    private static String encodable(PDFont font, String text) throws IOException {
        var printable = new StringBuilder(text.length());
        for (int point : text.codePoints().toArray()) {
            String glyph = Character.toString(point);
            try {
                font.encode(glyph);
                printable.append(glyph);
            } catch (IllegalArgumentException error) {
                printable.append('?');
            }
        }
        return printable.toString();
    }
}
