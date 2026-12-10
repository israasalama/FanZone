package eg.fanzone.account;

import com.fasterxml.jackson.databind.JsonNode;
import eg.fanzone.platform.Json;

import java.util.Locale;
import java.util.regex.Pattern;

record Registration(String name, String email, String phone, String password, String type, String document) {
    static Registration from(JsonNode body) {
        String name = Json.text(body, "fullName", 150);
        String email = email(body);
        String phone = Json.text(body, "phone", 30);
        if (!phone.matches("\\+?[0-9]{8,15}")) {
            throw Json.invalid("Enter a mobile number with 8 to 15 digits and an optional leading +.");
        }
        String type = Json.text(body, "identityType", 20);
        String document = Json.text(body, "identityNumber", 20).toUpperCase(Locale.ROOT);
        switch (type) {
            case "NATIONAL_ID" -> {
                if (!document.matches("[0-9]{14}")) {
                    throw Json.invalid("Enter a 14-digit national ID number.");
                }
            }
            case "PASSPORT" -> {
                if (!document.matches("[A-Z0-9]{5,20}")) {
                    throw Json.invalid("Enter a passport number with 5 to 20 letters or digits.");
                }
            }
            default -> throw Json.invalid("Choose National ID or Passport.");
        }
        String password = password(body);
        if (password.length() < 8) {
            throw Json.invalid("Use at least eight characters for your password.");
        }
        JsonNode confirmation = body.path("confirmPassword");
        if (!confirmation.isTextual() || !password.equals(confirmation.asText())) {
            throw Json.invalid("The password and confirmation must match.");
        }
        return new Registration(name, email, phone, password, type, document);
    }

    private static final Pattern EMAIL = Pattern.compile(
            "[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?" +
            "(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+");

    static String email(JsonNode body) {
        String value = Json.text(body, "email", 254).toLowerCase(Locale.ROOT);
        if (!EMAIL.matcher(value).matches() || value.startsWith(".") || value.contains("..") ||
                value.contains(".@")) {
            throw Json.invalid("Enter a valid email address.");
        }
        return value;
    }

    static String password(JsonNode body) {
        JsonNode value = body.path("password");
        if (!value.isTextual() || value.asText().isEmpty() || value.asText().length() > 128) {
            throw Json.invalid("Enter a password of up to 128 characters.");
        }
        return value.asText();
    }
}
