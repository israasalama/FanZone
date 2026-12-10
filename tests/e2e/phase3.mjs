import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, withChrome } from "./browser.mjs";

const site = new URL(process.env.FANZONE_URL || "https://localhost:8443/");
const password = "123456789";
const nonce = randomUUID().slice(0, 8);
const q = JSON.stringify;
const el = selector => "document.querySelector(" + q(selector) + ")";

function ready(tab, expression, label) {
    return until(async () => {
        try {
            return await tab.evaluate(expression);
        } catch (error) {
            if (/execution context|Cannot find context|Inspected target navigated/i.test(error.message)) {
                return false;
            }
            throw error;
        }
    }, label);
}

function text(tab, selector, expected) {
    return ready(tab, el(selector) + "?.textContent.includes(" + q(expected) + ")", selector + " shows " + expected);
}

async function open(tab, path = "/") {
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false });
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const url = new URL(path, site);
    await tab.send("Page.navigate", { url: url.href });
    await ready(tab, "location.href === " + q(url.href) + " && !!document.querySelector('main')", "page " + path);
}

async function click(tab, selector) {
    await ready(tab, el(selector) + " && !" + el(selector) + ".disabled", "button " + selector);
    await tab.evaluate(el(selector) + ".click()");
}

async function fill(tab, selector, values) {
    const expr = "(() => { const form=" + el(selector) + "; for (const [key,value] of Object.entries(" + q(values) +
        ")) form.elements.namedItem(key).value=value; if (!form.checkValidity()) throw Error('Form " + selector +
        " invalid'); form.requestSubmit(form.querySelector('button[type=submit]')); })()";
    await tab.evaluate(expr);
}

async function api(tab, method, path, body) {
    const script = "(async () => { const token=sessionStorage.getItem('fanzone-session'); const headers={'Content-Type':'application/json'};" +
        "if(token) headers.Authorization='Bearer '+token; const response=await fetch(" + q("/api/v1" + path) +
        ",{method:" + q(method) + ",headers,body:" + (body ? q(JSON.stringify(body)) : "undefined") +
        "}); return {status:response.status,data:await response.json()}; })()";
    const evaluated = await tab.send("Runtime.evaluate", { expression: script, awaitPromise: true, returnByValue: true });
    const result = evaluated.result.value;
    assert(result && result.status < 300, JSON.stringify(result ?? evaluated.exceptionDetails));
    return result.data;
}

async function login(tab, email, label) {
    await ready(tab, el("#match-select") + " && !" + el("#match-select") + ".disabled", "live catalogue");
    await click(tab, "#sign-in");
    await fill(tab, "#login-form", { email, password: label === "Admin" ? "987654321" : password });
    await text(tab, "#account-label", label);
}

async function fan(tab, alias, label, match) {
    await open(tab, "/?match=" + match);
    const email = alias + "-" + nonce + "@fanzone.test";
    await api(tab, "POST", "/auth/register", { fullName: label, email, phone: "01000001234",
        identityType: "PASSPORT", identityNumber: alias + nonce, password, confirmPassword: password });
    await login(tab, email, label);
    return email;
}

async function screenshot(tab, name) {
    if (process.env.FANZONE_SCREENSHOTS) {
        await tab.send("Page.bringToFront");
        const { data } = await tab.send("Page.captureScreenshot", { format: "png" });
        await writeFile(join(process.env.FANZONE_SCREENSHOTS, name + ".png"), Buffer.from(data, "base64"));
    }
}

async function mobileLayout(tab, label) {
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await ready(tab, "innerWidth === 390 && document.documentElement.scrollWidth <= innerWidth", label + " fits 390px");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false });
}

async function station(tab, gate, match) {
    await open(tab);
    await ready(tab, el("#match-select") + " && !" + el("#match-select") + ".disabled", "live catalogue and initialized login");
    await click(tab, "#sign-in");
    await ready(tab, el("#account-dialog") + "?.open", "shared login dialog");
    await fill(tab, "#login-form", { email: "gate@fanzone.test", password: "987654321" });
    await ready(tab, "location.pathname === '/gate.html'", "automatic Gate Worker redirect");
    await text(tab, "#gate-worker", "FanZone Gate Worker · Gate Worker");
    await ready(tab, el("#gate-connect button") + " && !" + el("#gate-connect button") + ".disabled",
        "gate connection handler");
    await fill(tab, "#gate-connect", { gate: "gate-" + gate, key: gate === "a" ? "0000" : "1111" });
    await text(tab, "#gate-freshness", "Online");
    await ready(tab, el("#gate-scan select") + ".querySelector(" + q("option[value=" + q(match) + "]") +
        ") !== null", "the paid match gate feed");
    await tab.evaluate(el("#gate-scan select") + ".value=" + q(match));
}

async function scan(tab, match, token, outcome) {
    const start = performance.now();
    await fill(tab, "#gate-scan", { match, payload: token });
    await ready(tab, el("#gate-result") + ".dataset.outcome === " + q(outcome), "gate outcome " + outcome);
    return performance.now() - start;
}

function network(tab, offline) {
    return tab.send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
}

await withChrome(async (admin, newTab) => {
    await open(admin);
    await login(admin, "admin@fanzone.test", "Admin");
    const stadium = (await api(admin, "GET", "/admin/stadiums")).stadiums.find(item => item.id === "cairo-international");
    const now = Date.now();
    const fixture = {
        stadiumId: stadium.id, homeTeam: "Legends Cup " + nonce, awayTeam: "Harbour Athletic",
        publishedAt: new Date(now - 7200000).toISOString(), releaseAt: new Date(now - 3600000).toISOString(),
        kickoffAt: new Date(now + 25 * 86400000).toISOString()
    };
    const { id: match } = await api(admin, "POST", "/admin/matches", fixture);
    const { id: category } = await api(admin, "POST", "/admin/categories",
        { matchId: match, standKey: "west", name: "West Stand", priceEgp: 425, capacity: 30 });
    const buyer = await newTab();
    const guest = await newTab();
    try {
        await api(admin, "POST", "/payments/gateway", { available: true });
        await fan(buyer, "buyer", "Demo Buyer", match);
        const guestEmail = await fan(guest, "guest", "Demo Friend", match);
        await buyer.send("Page.bringToFront");
        await ready(buyer, el("#stadium-viewport") + ".dataset.renderer==='webgl'", "the stadium to render");
        await click(buyer, "[data-category-id=" + q(category) + "]");
        assert.equal(await buyer.evaluate(el("#stadium-viewport") + ".dataset.view"), "pitch");
        await click(buyer, "#reserve-action");
        await fill(buyer, "#friend-form", { email: guestEmail });
        await text(buyer, "#selected-holders", "Demo Friend");
        await click(buyer, "#confirm-hold");
        await text(buyer, "#reservations", fixture.homeTeam);
        await click(buyer, "[data-hold-action=request]");
        await click(guest, "#refresh-bookings");
        await text(guest, "#authorization-inbox", fixture.homeTeam);
        await click(guest, "[data-decision=APPROVED]");
        await text(guest, "#booking-status", "Request approved.");
        await buyer.send("Page.bringToFront");
        await text(buyer, "#reservations", "Approved");
        await click(buyer, "[data-hold-action=checkout]");
        await text(buyer, "#payment-state", "Choose a payment outcome to continue.");
        await text(buyer, "#gateway-title", "Payment");
        await text(buyer, ".payment-gateway .muted", "Demo checkout — no real charges.");
        await text(buyer, "#payment-amount", "850 EGP");
        await screenshot(buyer, "phase-3-payment");
        await mobileLayout(buyer, "Checkout");

        await text(admin, "#gateway-status", "Available");
        await click(admin, "#gateway-toggle");
        await text(admin, "#gateway-status", "outage in progress");
        await text(buyer, "#payment-state", "Gateway unavailable");
        await screenshot(buyer, "phase-3-outage");
        await click(admin, "#gateway-toggle");
        await text(buyer, "#payment-state", "Choose a payment outcome to continue.");
        await click(buyer, "[data-scenario=SUCCEEDED]");
        await text(buyer, "#payment-state", "Booking confirmed");
        await click(buyer, "#payment-tickets:not([hidden])");
        await ready(buyer, "[...document.querySelectorAll('.ticket-stub img')].some(image=>image.complete && image.naturalWidth>0)",
            "the buyer’s signed QR ticket");
        await text(buyer, "#ticket-list", fixture.homeTeam);
        await screenshot(buyer, "phase-3-ticket");
        await mobileLayout(buyer, "Signed ticket");
        const token = await buyer.evaluate(el(".ticket-payload textarea") + ".value");
        await open(guest, "/tickets.html");
        await text(guest, "#ticket-list", "Demo Friend");
        const friendToken = await guest.evaluate(el(".ticket-payload textarea") + ".value");
        assert.notEqual(token, friendToken);
        console.log("PASS  Stadium and group authorization, payment page, visible outage and recovery, distinct QR tickets in Chrome");

        const gateA = await newTab();
        const gateB = await newTab();
        const anonymous = await newTab();
        await open(anonymous);
        await anonymous.evaluate("localStorage.setItem('fanzone-gate-v2-test', 'legacy cache')");
        await anonymous.send("Page.navigate", { url: new URL("/gate.html", site).href });
        await ready(anonymous, "new URLSearchParams(location.search).get('signin') === 'gate' && document.querySelector('#account-dialog')?.open",
            "logged-out gate redirect to shared login");
        assert.equal(await anonymous.evaluate("localStorage.getItem('fanzone-gate-v2-test')"), null);
        await open(guest, "/gate.html");
        await text(guest, "#gate-access", "reserved for Gate Workers");
        assert(await guest.evaluate("document.querySelector('#gate-operations').hidden"));
        await station(gateA, "a", match);
        await station(gateB, "b", match);
        for (const gate of [gateA, gateB]) {
            await click(gate, "#gate-mode");
            await text(gate, "#gate-freshness", "Offline");
            await network(gate, true);
            await scan(gate, match, token, "ACCEPTED");
            assert(await gate.evaluate("!Object.keys(localStorage).some(k=>k.startsWith('fanzone-gate-'))"));
        }
        const altered = token.split(".");
        altered[2] = (altered[2].startsWith("A") ? "B" : "A") + altered[2].slice(1);
        await scan(gateA, match, altered.join("."), "ALTERED");
        await scan(gateA, match, "invalid-offline-qr", "INVALID");
        const offlineReplay = await scan(gateA, match, token, "REUSED");
        await network(gateA, false);
        await click(gateA, "#gate-mode");
        await text(gateA, "#gate-freshness", "Online");
        const syncStart = performance.now();
        await network(gateB, false);
        await click(gateB, "#gate-mode");
        await text(gateB, "#gate-result", "offline replay across gates");
        const syncFeedback = performance.now() - syncStart;
        await text(gateB, "#gate-freshness", "Online");
        await text(gateB, "#gate-audit", "offline replay across gates");
        await screenshot(gateB, "phase-3-gate");
        await mobileLayout(gateB, "Gate Worker dashboard");
        await scan(gateB, match, friendToken, "ACCEPTED");
        await scan(gateB, match, friendToken, "REUSED");
        await scan(gateB, match, "invalid-qr", "INVALID");
        await text(gateB, "#gate-summary", "rejected");
        await click(gateB, "#gate-mode");
        await text(gateB, "#gate-freshness", "Offline");
        await gateB.evaluate("Date.now = () => Number.MAX_SAFE_INTEGER");
        await fill(gateB, "#gate-scan", { match, payload: token });
        await ready(gateB, "location.pathname === '/' && !sessionStorage.getItem('fanzone-session')",
            "expired offline operator returned to login");
        await click(gateA, "#gate-sign-out");
        await ready(gateA, "location.pathname === '/' && !sessionStorage.getItem('fanzone-session')",
            "operator logout cleared the session");
        assert.deepEqual([admin, buyer, guest, gateA, gateB, anonymous].flatMap(tab => tab.uncaught), []);
        console.log("PASS  Chrome verified the public-key snapshot offline, rejected same-gate reuse and flagged cross-gate replay on sync");
        console.log("PASS  Checkout, signed ticket and gate layouts fit the 390px mobile viewport");
        console.log("PASS  Anonymous gate redirect, Fan denial, legacy cache removal, offline expiry and operator logout");
        console.log("QAS-03 Chrome feedback: offline reuse " + offlineReplay.toFixed(1) +
            " ms; cross-gate sync feedback " + syncFeedback.toFixed(1) + " ms");
    } finally {
        await api(admin, "POST", "/payments/gateway", { available: true });
        await api(admin, "PUT", "/admin/matches/" + match, {
            ...fixture, publishedAt: new Date(now + 86400000).toISOString(), releaseAt: new Date(now + 172800000).toISOString()
        });
    }
});
