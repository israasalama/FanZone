import { api, busy, message, node } from "./api.js";
import { renderMatchLabel } from "./club-logos.js";

const list = document.querySelector("#ticket-list");
const status = document.querySelector("#tickets-status");
const refresh = document.querySelector("#ticket-refresh");
const signIn = document.querySelector("#tickets-sign-in");
const date = new Intl.DateTimeFormat("en-EG", {
    timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short"
});
let loading = false;
let shown;

function fact(title, value) {
    const block = node("div");
    block.append(node("dt", title), node("dd", value));
    return block;
}

function card(detail, holder) {
    const ticket = detail.ticket;
    const article = node("article", "", "digital-ticket");
    article.dataset.ticketId = ticket.id;
    const body = node("div", "", "ticket-information");
    const cover = node("div", "", "ticket-cover");
    const statusLine = node("div", "", "ticket-cover-top");
    const badge = node("span", ticket.status === "USED" ? "Scanned" : "Ready for entry", "ticket-badge");
    badge.dataset.state = ticket.status === "USED" ? "neutral" : "good";
    statusLine.append(node("span", "FANZONE", "ticket-wordmark"), badge);
    const title = node("h2");
    renderMatchLabel(title, ticket.match);
    cover.append(statusLine, title, node("p", ticket.venue, "ticket-venue"));
    const metadata = node("dl", "", "journey-facts");
    metadata.append(fact("Ticket holder", holder), fact("Category", ticket.category),
        fact("Kickoff · Cairo time", date.format(new Date(ticket.kickoffAt))), fact("Ticket reference", ticket.id));
    body.append(cover, metadata);

    const stub = node("div", "", "ticket-stub");
    const qr = node("img");
    qr.alt = "Digitally signed QR code for " + ticket.match;
    qr.width = qr.height = 174;
    qr.src = "data:image/png;base64," + detail.qrPngBase64;
    const details = node("details", "", "ticket-payload");
    const summary = node("summary", "Gate simulator payload");
    const input = node("textarea");
    input.value = ticket.qrToken;
    input.readOnly = true;
    input.setAttribute("aria-label", "Signed QR payload");
    const copy = node("button", "Copy payload", "button compact secondary");
    copy.type = "button";
    copy.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(input.value);
            copy.textContent = "Copied";
        } catch {
            input.focus();
            input.select();
        }
    });
    details.append(summary, input, copy);
    stub.append(node("p", "Scan at the gate", "stub-label"), qr, details);
    article.append(body, stub);
    return article;
}

async function load() {
    if (loading) {
        return;
    }
    loading = true;
    try {
        const [fan, history] = await Promise.all([api("/auth/me"), api("/tickets/me")]);
        signIn.hidden = true;
        const signature = history.tickets.map(ticket => ticket.id + ":" + ticket.status).join(",");
        if (shown !== signature) {
            const details = await Promise.all(history.tickets.map(ticket => api("/tickets/" + ticket.id)));
            list.replaceChildren(...details.map(ticket => card(ticket, fan.name)));
            shown = signature;
        }
        message(status, history.tickets.length ? "" : "Issued tickets will appear here once your booking is confirmed.");
    } catch (error) {
        signIn.hidden = error.status !== 401;
        message(status, error.status === 401 ? "Sign in at FanZone to view your tickets." : error.message, true);
    } finally {
        loading = false;
    }
}

refresh.addEventListener("click", () => busy(refresh, load));
load();
setInterval(() => {
    if (shown !== undefined && !document.hidden) {
        load();
    }
}, 2500);
