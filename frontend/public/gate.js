import { clearLegacyGateStorage } from "./account.js";
import { api, busy, hasSession, message, node, post, setToken } from "./api.js";

const connect = document.querySelector("#gate-connect");
const form = document.querySelector("#gate-scan");
const mode = document.querySelector("#gate-mode");
const result = document.querySelector("#gate-result");
const errorMessage = document.querySelector("#gate-error");
const log = document.querySelector("#gate-log");
const operations = document.querySelector("#gate-operations");
const sessionNav = document.querySelector("#gate-session");
const access = document.querySelector("#gate-access");
const signOut = document.querySelector("#gate-sign-out");
const date = new Intl.DateTimeFormat("en-EG", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "medium" });
const captions = {
    ACCEPTED: "Ticket accepted",
    ALTERED: "Rejected · altered QR signature",
    INVALID: "Rejected · invalid ticket",
    REUSED: "Rejected · ticket already used",
    WRONG_MATCH: "Rejected · ticket belongs to another match",
    CROSS_GATE_REPLAY: "Rejected · offline replay across gates"
};
let station;
let data;
let offline = false;
let expiresAt = 0;
let feedExpiresAt = 0;
let expiryTimer;
let closed = false;
let operating = false;
const logoutChannel = new BroadcastChannel("fanzone-gate-session");

function clearGate() {
    closed = true;
    clearTimeout(expiryTimer);
    station = data = undefined;
    offline = false;
    operations.hidden = sessionNav.hidden = log.hidden = true;
    connect.reset();
    form.reset();
    form.elements.namedItem("match").replaceChildren(new Option("Connect a gate first", ""));
    document.querySelector("#gate-audit").replaceChildren();
    document.querySelector("#gate-summary").textContent = "";
    document.querySelector("#gate-worker").textContent = "";
    document.querySelector("#gate-freshness").textContent = "";
    document.querySelector("#gate-queue").textContent = "";
    message(errorMessage);
    delete result.dataset.outcome;
    result.textContent = "Waiting for a scan.";
}

function leave() {
    clearGate();
    setToken(null);
    location.replace("/?signin=gate");
}

function validSession() {
    if (closed) return false;
    if (Date.now() >= expiresAt || (offline && performance.now() >= feedExpiresAt)) {
        leave();
        return false;
    }
    return true;
}

function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const remaining = Math.min(expiresAt - Date.now(), offline ? feedExpiresAt - performance.now() : Infinity);
    expiryTimer = setTimeout(() => { if (validSession()) scheduleExpiry(); }, Math.max(0, remaining));
}

function showError(error) {
    if (closed) return;
    if (error.code === "UNAUTHENTICATED" || error.status === 403) {
        leave();
    } else {
        message(errorMessage, error.message, true);
    }
}

async function operate(button, action) {
    if (operating || !validSession()) return;
    operating = true;
    try {
        await busy(button, action);
    } finally {
        operating = false;
    }
}

function headers() {
    return { "X-Gate-ID": station.gate, "X-Gate-Key": station.key };
}

function show(outcome, label = "") {
    result.textContent = captions[outcome] + (label ? " · " + label : "");
    result.dataset.state = outcome === "ACCEPTED" ? "good" : "bad";
    result.dataset.outcome = outcome;
}

function updateControls() {
    const time = data.snapshot?.createdAt;
    document.querySelector("#gate-freshness").textContent = (offline ? "Offline" : "Online") + " · "
        + (time ? "Feed loaded " + date.format(new Date(time)) + " Cairo time" : "Feed unavailable");
    document.querySelector("#gate-queue").textContent = data.pending.length + " scans waiting to sync";
    document.querySelector("#gate-controls").hidden = false;
    mode.textContent = offline ? "Go online and sync" : "Switch offline";
}

function renderFeed(snapshot) {
    data.snapshot = snapshot;
    feedExpiresAt = performance.now() + 15 * 60 * 1000;
    const select = form.elements.namedItem("match");
    const previous = select.value;
    select.replaceChildren(...data.snapshot.matches.map(match => new Option(match.title, match.id)));
    if (!data.snapshot.matches.length) {
        select.append(new Option("No issued tickets yet", ""));
    }
    if (data.snapshot.matches.some(match => match.id === previous)) {
        select.value = previous;
    }
    select.disabled = false;
    form.querySelector("button").disabled = !data.snapshot.matches.length;
    updateControls();
}

async function loadFeed() {
    const snapshot = await api("/gate/valid-tickets", { headers: headers() });
    if (validSession()) renderFeed(snapshot);
}

async function audit() {
    const events = await api("/gate/audit", { headers: headers() });
    if (!validSession()) return;
    document.querySelector("#gate-alert").hidden = !events.staffAlert;
    document.querySelector("#gate-audit").replaceChildren(...events.records.map(record =>
        node("li", date.format(new Date(record.receivedAt)) + " · " + captions[record.outcome]
            + (record.offline ? " · synced" : ""))));
    const accepted = events.records.filter(record => record.outcome === "ACCEPTED").length;
    document.querySelector("#gate-summary").textContent =
        accepted + " accepted · " + (events.records.length - accepted) + " rejected in the displayed history";
    log.hidden = false;
}

function decode(segment) {
    return Uint8Array.from(atob(segment.replaceAll("-", "+").replaceAll("_", "/")), value => value.charCodeAt(0));
}

function canonical(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function offlineDecision(scan) {
    const parts = scan.ticketToken.split(".");
    if (parts.length !== 3 || parts[0] !== "FZ1" || scan.ticketToken.length > 512) {
        return "INVALID";
    }
    try {
        const payload = decode(parts[1]);
        const signature = decode(parts[2]);
        if (signature.length !== 64 || canonical(payload) !== parts[1] || canonical(signature) !== parts[2]) {
            return "ALTERED";
        }
        const key = await crypto.subtle.importKey("spki", decode(data.snapshot.publicKey),
            { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
        const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature,
            new TextEncoder().encode(parts[0] + "." + parts[1]));
        if (!valid) {
            return "ALTERED";
        }
        const [ticket, match] = new TextDecoder().decode(payload).split("\n");
        if (match !== scan.matchId) {
            return "WRONG_MATCH";
        }
        const issued = data.snapshot.tickets.find(item => item.ticketId === ticket && item.matchId === match);
        if (!issued) {
            return data.used.includes(ticket) ? "REUSED" : "INVALID";
        }
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scan.ticketToken));
        const fingerprint = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
        if (fingerprint !== issued.tokenHash) {
            return "ALTERED";
        }
        if (data.used.includes(ticket)) {
            return "REUSED";
        }
        data.used.push(ticket);
        return "ACCEPTED";
    } catch {
        return "INVALID";
    }
}

async function send(scan) {
    const response = await api("/gate/scan-results", { method: "POST", headers: headers(), body: scan });
    if (!validSession()) return;
    if (response.outcome === "ACCEPTED" && !data.used.includes(response.ticketId)) {
        data.used.push(response.ticketId);
    }
    data.pending = data.pending.filter(item => item.scanId !== scan.scanId);
    return response.outcome;
}

async function sync() {
    let report;
    for (const scan of [...data.pending]) {
        if (!validSession()) return;
        const outcome = await send(scan);
        if (!report || report !== "CROSS_GATE_REPLAY") {
            report = outcome;
        }
    }
    if (report && validSession()) {
        show(report, "synced");
    }
}

connect.addEventListener("submit", event => {
    event.preventDefault();
    if (!validSession()) return;
    const candidate = Object.fromEntries(new FormData(connect));
    if (data?.pending.length && station.gate !== candidate.gate) {
        message(errorMessage, "Sync this station’s pending scans before switching gates.", true);
        return;
    }
    operate(event.submitter, async () => {
        try {
            const snapshot = await api("/gate/valid-tickets", {
                headers: { "X-Gate-ID": candidate.gate, "X-Gate-Key": candidate.key }
            });
            if (!validSession()) return;
            if (station?.gate !== candidate.gate) data = { pending: [], used: [] };
            station = candidate;
            connect.elements.namedItem("key").value = "";
            offline = false;
            scheduleExpiry();
            renderFeed(snapshot);
            message(errorMessage);
            if (data.pending.length) {
                await sync();
                if (validSession()) await loadFeed();
            }
            if (validSession()) await audit();
        } catch (error) {
            showError(error);
        }
    });
});

mode.addEventListener("click", () => operate(mode, async () => {
    if (!validSession()) return;
    if (!offline) {
        try {
            await loadFeed();
        } catch (error) {
            // A recent, already authorized feed can be used when connectivity has just been lost.
            if (error.status || performance.now() >= feedExpiresAt) {
                showError(error);
                return;
            }
        }
        if (!validSession()) return;
        offline = true;
        scheduleExpiry();
        updateControls();
        return;
    }
    try {
        await sync();
        if (!validSession()) return;
        await Promise.all([loadFeed(), audit()]);
        if (!validSession()) return;
        offline = false;
        scheduleExpiry();
        message(errorMessage);
    } catch (error) {
        showError(error);
    } finally {
        if (validSession()) updateControls();
    }
}));

form.addEventListener("submit", event => {
    event.preventDefault();
    if (!validSession() || !station) return;
    const fields = Object.fromEntries(new FormData(form));
    operate(event.submitter, async () => {
        const scan = { scanId: crypto.randomUUID(), matchId: fields.match, ticketToken: fields.payload.trim(), offline };
        if (offline) {
            scan.localOutcome = await offlineDecision(scan);
        }
        if (!validSession()) return;
        data.pending.push(scan);
        try {
            const outcome = offline ? scan.localOutcome : await send(scan);
            if (!validSession()) return;
            show(outcome, offline ? "offline" : "");
            message(errorMessage);
            if (!offline) {
                await audit();
            }
        } catch (error) {
            showError(error);
        } finally {
            if (validSession()) updateControls();
        }
    });
});

signOut.addEventListener("click", () => {
    // post captures the bearer before local state is discarded even if the network is unavailable.
    const revoke = post("/auth/logout").catch(() => {});
    logoutChannel.postMessage("signed-out");
    clearGate();
    setToken(null);
    Promise.race([revoke, new Promise(resolve => setTimeout(resolve, 2000))]).then(leave);
});
logoutChannel.onmessage = event => { if (event.data === "signed-out" && !sessionNav.hidden) leave(); };
window.addEventListener("pagehide", clearGate);
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

clearLegacyGateStorage();
if (!hasSession()) {
    leave();
} else {
    try {
        const user = await api("/auth/me");
        if (!closed && user.role === "GATE_WORKER") {
            expiresAt = Date.parse(user.expiresAt);
            if (!Number.isFinite(expiresAt) || !validSession()) {
                leave();
            } else {
                document.querySelector("#gate-worker").textContent = user.name + " · Gate Worker";
                access.hidden = true;
                operations.hidden = sessionNav.hidden = false;
                connect.querySelector("button").disabled = false;
                scheduleExpiry();
            }
        } else if (!closed) {
            access.textContent = "Gate operations are reserved for Gate Workers.";
            document.querySelector("#gate-return").hidden = false;
        }
    } catch (error) {
        if (error.status === 401) leave();
        else if (!closed) {
            access.textContent = "Could not verify your Gate Worker session. Reconnect and reload to continue.";
            document.querySelector("#gate-return").hidden = false;
        }
    }
}
