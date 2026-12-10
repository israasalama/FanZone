import { api, busy, message, money, node, post } from "./api.js";
import { renderMatchLabel } from "./club-logos.js";

const approvalLabels = {
    SELF: "Your ticket",
    NOT_REQUESTED: "Approval required",
    PENDING: "Awaiting approval",
    APPROVED: "Approved",
    REJECTED: "Rejected"
};
const holdLabels = {
    HELD: "Held",
    PAYMENT_PENDING: "Payment pending",
    PAYMENT_UNKNOWN: "Payment under review",
    PAYMENT_FAILED: "Payment failed · tickets released",
    CONFIRMED: "Confirmed",
    REFUND_PENDING: "Refund in progress",
    REFUNDED: "Payment refunded",
    EXPIRED: "Expired"
};

export function bookingControls({ signIn, refreshMatches }) {
    const reserve = document.querySelector("#reserve-action");
    const dialog = document.querySelector("#hold-dialog");
    const self = document.querySelector("#include-self");
    const friendForm = document.querySelector("#friend-form");
    const holders = document.querySelector("#selected-holders");
    const total = document.querySelector("#hold-total");
    const confirm = document.querySelector("#confirm-hold");
    const holdStatus = document.querySelector("#hold-status");
    const workspace = document.querySelector("#workspace");
    const status = document.querySelector("#booking-status");
    const reservations = document.querySelector("#reservations");
    const inbox = document.querySelector("#authorization-inbox");
    const deepLink = new URLSearchParams(location.search).get("authorization");
    const selectedFriends = new Map();
    let openedRequest;
    let viewer;
    let match;
    let category;
    let holdChoice;
    let refreshGeneration = 0;
    let previousReservations;
    let previousInbox;
    let loading = false;
    let timers = [];

    function updateAction() {
        reserve.hidden = !category || Boolean(viewer && viewer.role !== "FAN");
        reserve.disabled = !category || category.remaining === 0 || !match?.salesOpen;
        reserve.textContent = viewer ? "Reserve tickets" : "Sign in to reserve";
    }

    function choose(nextMatch, nextCategory) {
        match = nextMatch;
        category = nextCategory;
        updateAction();
    }

    function setViewer(next) {
        viewer = next;
        refreshGeneration++;
        loading = false;
        previousReservations = previousInbox = undefined;
        timers = [];
        reservations.replaceChildren();
        inbox.replaceChildren();
        message(status);
        workspace.hidden = viewer?.role !== "FAN";
        updateAction();
        if (!workspace.hidden) {
            refresh();
        } else if (dialog.open) {
            dialog.close();
        }
    }

    function holderList() {
        return [...(self.checked ? [viewer.id] : []), ...selectedFriends.keys()];
    }

    function renderHolders() {
        holders.replaceChildren();
        for (const [id, friend] of selectedFriends) {
            const item = node("li");
            const remove = node("button", "Remove", "button compact secondary");
            remove.type = "button";
            remove.setAttribute("aria-label", "Remove " + friend.name);
            remove.addEventListener("click", () => {
                selectedFriends.delete(id);
                renderHolders();
            });
            item.append(node("span", friend.name), remove);
            holders.append(item);
        }
        const quantity = holderList().length;
        total.textContent = quantity + (quantity === 1 ? " ticket · " : " tickets · ") + money(holdChoice.priceEgp * quantity);
        confirm.disabled = quantity === 0;
    }

    reserve.addEventListener("click", () => {
        if (!viewer) {
            signIn();
            return;
        }
        holdChoice = category;
        selectedFriends.clear();
        self.checked = true;
        friendForm.reset();
        renderMatchLabel(document.querySelector("#hold-summary"),
            match.homeTeam + " vs " + match.awayTeam + " · " + category.name);
        message(holdStatus);
        renderHolders();
        dialog.showModal();
    });
    self.addEventListener("change", renderHolders);
    friendForm.addEventListener("submit", event => {
        event.preventDefault();
        busy(event.submitter, async () => {
            try {
                const friend = await post("/friends/lookup", Object.fromEntries(new FormData(friendForm)));
                selectedFriends.set(friend.id, friend);
                message(holdStatus);
                friendForm.reset();
                renderHolders();
            } catch (error) {
                message(holdStatus, error.message, true);
            }
        });
    });
    confirm.addEventListener("click", () => busy(confirm, async () => {
        let hold;
        try {
            hold = await post("/reservations", { categoryId: holdChoice.id, holderIds: holderList() });
        } catch (error) {
            message(holdStatus, error.message, true);
            if (error.code === "SOLD_OUT") {
                await refreshMatches();
            }
            return;
        }
        dialog.close();
        message(status, "Tickets held for ten minutes.");
        await Promise.all([refresh(true), refreshMatches()]);
        document.getElementById("reservation-" + hold.reservationId)?.scrollIntoView({ block: "center" });
    }));

    function reservationCard(hold) {
        const active = hold.status === "HELD";
        const inPayment = ["PAYMENT_PENDING", "PAYMENT_UNKNOWN"].includes(hold.status);
        const card = node("article", "", "card");
        card.id = "reservation-" + hold.reservationId;
        card.dataset.reservationId = hold.reservationId;
        const title = node("h4");
        renderMatchLabel(title, hold.matchAndCategory);
        card.append(title);
        const meta = node("p");
        meta.append(node("span", money(hold.totalAmountEgp) + " · "));
        const timer = node("span", active ? "" : (holdLabels[hold.status] ?? hold.status), "countdown");
        if (active || inPayment) {
            timers.push({
                timer, card, prefix: inPayment ? holdLabels[hold.status] + " · " : "",
                deadline: Date.now() + (Date.parse(hold.expiresAt) - Date.parse(hold.serverTime))
            });
        }
        meta.append(timer);
        card.append(meta);
        const line = node("p", "", "message message-inline");
        line.setAttribute("role", "status");
        const items = node("ul");
        for (const item of hold.items) {
            const row = node("li");
            row.append(node("span", item.holderName + " · " + approvalLabels[item.authorizationStatus]));
            if (active && item.authorizationStatus === "NOT_REQUESTED") {
                const send = node("button", "Request approval", "button compact secondary");
                send.type = "button";
                send.dataset.holdAction = "request";
                send.addEventListener("click", () => busy(send, async () => {
                    try {
                        await post("/authorizations", { reservationId: hold.reservationId, friendId: item.holderId });
                        await refresh(true);
                        message(status, "Approval request sent.");
                    } catch (error) {
                        message(line, error.message, true);
                    }
                }));
                row.append(send);
            }
            items.append(row);
        }
        card.append(items);
        if (active || inPayment) {
            const checkout = node("button", inPayment ? "Resume payment" : "Continue to payment", "button compact");
            checkout.type = "button";
            checkout.dataset.holdAction = "checkout";
            checkout.addEventListener("click", () => busy(checkout, async () => {
                try {
                    const result = await post("/checkout", { reservationId: hold.reservationId });
                    location.assign(result.paymentUrl);
                } catch (error) {
                    message(line, error.message, true);
                    if (error.code === "HOLD_EXPIRED") {
                        await refresh(true);
                    }
                }
            }));
            card.append(checkout);
        }
        if (hold.status === "CONFIRMED") {
            const tickets = node("a", "View my tickets", "button compact");
            tickets.href = "/tickets.html";
            card.append(tickets);
        }
        card.append(line);
        return card;
    }

    function requestCard(request) {
        const card = node("article", "", "card");
        card.id = "authorization-" + request.id;
        card.dataset.authorizationId = request.id;
        card.tabIndex = -1;
        card.append(node("h4", request.buyerName + " requested a ticket for you"),
            node("p", request.match + " · " + request.category + " · " + money(request.priceEgp)),
            node("p", request.holdStatus === "EXPIRED" ? "Hold expired" : approvalLabels[request.status]));
        if (request.status === "PENDING" && request.holdStatus === "HELD") {
            const actions = node("div", "", "card-actions");
            for (const [caption, decision] of [["Approve", "APPROVED"], ["Reject", "REJECTED"]]) {
                const button = node("button", caption, "button compact" + (decision === "REJECTED" ? " secondary" : ""));
                button.type = "button";
                button.dataset.decision = decision;
                button.addEventListener("click", () => busy(button, async () => {
                    try {
                        await post("/authorizations/" + request.id + "/decision", { decision });
                        await refresh(true);
                        message(status, "Request " + decision.toLowerCase() + ".");
                    } catch (error) {
                        message(status, error.message, true);
                    }
                }));
                actions.append(button);
            }
            card.append(actions);
        }
        return card;
    }

    async function refresh(force = false) {
        if (viewer?.role !== "FAN" || (loading && !force)) {
            return;
        }
        const generation = ++refreshGeneration;
        loading = true;
        try {
            const [holds, requests] = await Promise.all([api("/reservations"), api("/authorizations")]);
            if (generation !== refreshGeneration) {
                return;
            }
            const holdKey = JSON.stringify(holds.reservations.map(({ serverTime, ...rest }) => rest));
            const inboxKey = JSON.stringify(requests.authorizations);
            if (previousReservations !== holdKey) {
                previousReservations = holdKey;
                timers = [];
                reservations.replaceChildren(...(holds.reservations.length
                    ? holds.reservations.map(reservationCard) : [node("p", "You have no reservations.", "muted")]));
                tick();
            }
            if (previousInbox !== inboxKey) {
                previousInbox = inboxKey;
                inbox.replaceChildren(...(requests.authorizations.length
                    ? requests.authorizations.map(requestCard) : [node("p", "You have no friend requests.", "muted")]));
            }
            if (deepLink && openedRequest !== deepLink) {
                const card = document.getElementById("authorization-" + deepLink);
                if (card) {
                    openedRequest = deepLink;
                    card.focus();
                }
            }
        } catch (error) {
            if (generation === refreshGeneration) {
                message(status, error.message, true);
            }
        } finally {
            if (generation === refreshGeneration) {
                loading = false;
            }
        }
    }

    function tick() {
        for (const item of timers) {
            const seconds = Math.max(0, Math.ceil((item.deadline - Date.now()) / 1000));
            const minutes = Math.floor(seconds / 60);
            const remainder = String(seconds % 60).padStart(2, "0");
            item.timer.textContent = seconds ? item.prefix + minutes + ":" + remainder + " left" : "Hold deadline reached";
            if (!seconds) {
                if (!item.prefix) {
                    item.card.querySelectorAll("[data-hold-action]").forEach(button => { button.disabled = true; });
                }
            }
        }
    }

    document.querySelector("#refresh-bookings").addEventListener("click", () => refresh(true));
    setInterval(tick, 250);
    setInterval(refresh, 3500);
    return { choose, setViewer };
}
