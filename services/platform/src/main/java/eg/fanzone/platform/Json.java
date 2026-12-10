package eg.fanzone.platform;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.UUID;

public final class Json {
    public static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS, DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);

    private Json() {}

    public static ApiException invalid(String message) {
        return new ApiException(400, "INVALID_INPUT", message);
    }

    public static String text(JsonNode node, String field, int max) {
        JsonNode value = node.path(field);
        if (!value.isTextual() || value.asText().isBlank() || value.asText().strip().length() > max) {
            throw invalid("Provide a valid " + field + ".");
        }
        return value.asText().strip();
    }

    public static int positiveInt(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isIntegralNumber() || !value.canConvertToInt() || value.asInt() < 1) {
            throw invalid(field + " must be a positive whole number.");
        }
        return value.asInt();
    }

    public static BigDecimal money(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (!value.isNumber()) {
            throw invalid(field + " must be a price in EGP.");
        }
        BigDecimal result = value.decimalValue().stripTrailingZeros();
        if (result.signum() < 0 || result.scale() > 2 || result.compareTo(new BigDecimal("99999999.99")) > 0) {
            throw invalid(field + " must be non-negative with up to two decimal places.");
        }
        return result.setScale(2);
    }

    public static Instant instant(JsonNode node, String field) {
        try {
            Instant value = Instant.parse(text(node, field, 35));
            if (value.isBefore(Instant.parse("2000-01-01T00:00:00Z")) ||
                    !value.isBefore(Instant.parse("9999-01-01T00:00:00Z"))) {
                throw invalid("Provide a supported " + field + ".");
            }
            return value;
        } catch (DateTimeParseException error) {
            throw invalid("Provide " + field + " as a UTC timestamp.");
        }
    }

    public static String uuid(String value) {
        try {
            if (value.length() == 36) {
                String canonical = UUID.fromString(value).toString();
                if (canonical.equalsIgnoreCase(value)) {
                    return canonical;
                }
            }
        } catch (IllegalArgumentException ignored) {
            // Return the same error for malformed UUIDs.
        }
        throw invalid("Provide a valid identifier.");
    }

    public static String uuid(JsonNode node, String field) {
        return uuid(text(node, field, 36));
    }
}
