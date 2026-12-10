package eg.fanzone.ticketing;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import org.junit.jupiter.api.Test;

import javax.imageio.ImageIO;
import java.io.ByteArrayInputStream;
import java.util.Base64;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;

class TicketSignatureTest {
    @Test
    void signedPayloadVerifiesAndProducesPng() throws Exception {
        var crypto = new TicketSignature(TicketSignature.generate());
        String id = UUID.randomUUID().toString();
        String token = TicketSignature.token(id, "local-match", crypto.sign(id, "local-match"));
        assertEquals(new TicketSignature.Verification("VALID", id, "local-match"), crypto.verify(token));
        var image = ImageIO.read(new ByteArrayInputStream(Base64.getDecoder().decode(QrImage.png(token))));
        int width = image.getWidth(), height = image.getHeight();
        var brightness = new RGBLuminanceSource(width, height, image.getRGB(0, 0, width, height, null, 0, width));
        assertEquals(token, new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(brightness))).getText());
    }

    @Test
    void rejectsChangedSignatureAndMalformedPayload() throws Exception {
        var crypto = new TicketSignature(TicketSignature.generate());
        String id = UUID.randomUUID().toString();
        String original = crypto.sign(id, "local-match");
        String changed = (original.startsWith("A") ? "B" : "A") + original.substring(1);
        assertEquals("ALTERED", crypto.verify(TicketSignature.token(id, "local-match", changed)).outcome());
        assertEquals("INVALID", crypto.verify("random-code").outcome());
    }
}
