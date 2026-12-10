import { api, message, money, post } from "./api.js";
import { renderMatchLabel } from "./club-logos.js";

const id = new URLSearchParams(location.search).get("id");
const actions = document.querySelector("#payment-actions");
const state = document.querySelector("#payment-state");
const errorMessage = document.querySelector("#payment-error");
const buttons = [...actions.querySelectorAll("button")];
let doing = false;
let answered = false;
let lastOrder;

function status(text, kind) {
    state.textContent = text;
    state.dataset.state = kind;
}

function render(payment, order) {
    document.querySelector("#payment-ref").textContent = payment.reservationId;
    document.querySelector("#payment-amount").textContent = money(payment.amountEgp);
    renderMatchLabel(document.querySelector("#payment-fixture"), order.matchAndCategory);
    const active = ["PENDING", "UNKNOWN"].includes(payment.status);
    actions.hidden = !active;
    const outcomePending = answered && active;
    buttons.forEach(button => { button.disabled = doing || !payment.gatewayAvailable || outcomePending ||
        Date.parse(payment.expiresAt) <= Date.now(); });
    document.querySelector("#payment-tickets").hidden = order.status !== "CONFIRMED";
    if (order.status === "CONFIRMED") {
        status("Payment approved. Booking confirmed.", "good");
    } else if (order.status === "REFUNDED" || payment.status === "REFUNDED") {
        status("Your reservation expired. The simulated refund is complete.", "neutral");
    } else if (order.status === "REFUND_PENDING" || payment.status === "REFUND_PENDING") {
        status("Your reservation expired. The simulated refund is in progress.", "pending");
    } else if (payment.status === "FAILED") {
        status("Payment unsuccessful. Your held tickets will be released.", "bad");
    } else if (payment.status === "SUCCEEDED") {
        status("Payment approved. Confirming your booking…", "pending");
    } else if (!payment.gatewayAvailable) {
        status("Gateway unavailable. FanZone will check your payment when it’s back.", "pending");
    } else if (payment.status === "UNKNOWN" || outcomePending) {
        status("Payment confirmation is pending. FanZone is checking the result.", "pending");
    } else {
        status("Choose a payment outcome to continue.", "neutral");
    }
}

async function refresh() {
    if (doing || !id) {
        return;
    }
    try {
        const payment = await api("/payments/" + encodeURIComponent(id));
        lastOrder = await api("/reservations/" + payment.reservationId);
        render(payment, lastOrder);
    } catch (error) {
        message(errorMessage, error.message, true);
    }
}

buttons.forEach(button => button.addEventListener("click", async () => {
    doing = true;
    buttons.forEach(item => { item.disabled = true; });
    message(errorMessage);
    try {
        const payment = await post("/payments/" + encodeURIComponent(id) + "/simulate", { scenario: button.dataset.scenario });
        answered = true;
        if (lastOrder) {
            render(payment, lastOrder);
        }
    } catch (error) {
        message(errorMessage, error.message, true);
    } finally {
        doing = false;
        refresh();
    }
}));

if (id) {
    refresh();
    setInterval(refresh, 1000);
} else {
    status("Open My bookings and select a reservation to continue to payment.", "neutral");
}
