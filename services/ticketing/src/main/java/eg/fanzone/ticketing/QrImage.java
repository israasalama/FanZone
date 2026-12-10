package eg.fanzone.ticketing;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.WriterException;
import com.google.zxing.qrcode.QRCodeWriter;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Base64;

final class QrImage {
    private QrImage() {}

    static String png(String token) {
        try (var result = new ByteArrayOutputStream()) {
            var matrix = new QRCodeWriter().encode(token, BarcodeFormat.QR_CODE, 280, 280);
            var image = new BufferedImage(matrix.getWidth(), matrix.getHeight(), BufferedImage.TYPE_BYTE_BINARY);
            for (int y = 0; y < matrix.getHeight(); y++) {
                for (int x = 0; x < matrix.getWidth(); x++) {
                    image.setRGB(x, y, matrix.get(x, y) ? 0xff000000 : 0xffffffff);
                }
            }
            ImageIO.write(image, "png", result);
            return Base64.getEncoder().encodeToString(result.toByteArray());
        } catch (IOException | WriterException error) {
            throw new IllegalStateException(error);
        }
    }
}
