import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, withChrome } from "./browser.mjs";

const site = new URL(process.env.FANZONE_URL || "https://localhost:8443/");
const mail = new URL(process.env.FANZONE_MAIL_URL || "http://localhost:8025/");
const nonce = randomUUID().slice(0, 8);
const password = "123456789";
const buyerEmail = "browser-buyer-" + nonce + "@fanzone.test";
const friendEmail = "browser-friend-" + nonce + "@fanzone.test";
const cairo = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
const clock = hours => cairo.format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
const quoted = value => JSON.stringify(value);
const element = selector => "document.querySelector(" + quoted(selector) + ")";

async function click(tab, selector) {
    await until(() => tab.evaluate(element(selector) + " !== null"), selector);
    await tab.evaluate(element(selector) + ".click()");
}

async function select(tab, selector, value) {
    await tab.evaluate(`(() => {
        const select = ${element(selector)};
        select.value = ${quoted(value)};
        select.dispatchEvent(new Event("change",{bubbles:true}));
    })()`);
}

async function fill(tab, selector, values) {
    await tab.evaluate(`(() => {
        const form = ${element(selector)};
        for (const [name, value] of Object.entries(${quoted(values)})) {
            const field = form.elements.namedItem(name);
            if (field.type === "checkbox") {
                field.checked = value;
            } else {
                field.value = value;
                if (field.name === "identityType") {
                    field.dispatchEvent(new Event("change", { bubbles: true }));
                }
            }
        }
        if (!form.checkValidity()) {
            throw new Error("Invalid test form " + form.id + " fields " +
                [...form.querySelectorAll(":invalid")].map(e => e.name));
        }
        form.requestSubmit(form.querySelector("button[type=submit]"));
    })()`);
}

function text(tab, selector, expected) {
    return until(() => tab.evaluate(element(selector) + "?.textContent.includes(" + quoted(expected) + ")"),
        selector + " to show " + expected);
}

async function screen(tab, name, scrollTo) {
    if (process.env.FANZONE_SCREENSHOTS) {
        await tab.send("Page.bringToFront");
        if (scrollTo) {
            await tab.evaluate(element(scrollTo) + ".scrollIntoView({block:'start'})");
        }
        const { data } = await tab.send("Page.captureScreenshot", { format: "png" });
        await writeFile(join(process.env.FANZONE_SCREENSHOTS, name + ".png"), Buffer.from(data, "base64"));
    }
}

async function open(tab, url = site) {
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await tab.send("Page.navigate", { url: url.href });
    await until(() => tab.evaluate("document.querySelector('#match-select')?.options.length > 0 && " +
        "document.querySelector('#match-select').disabled === false"), "live match catalogue");
}

async function login(tab, email, role) {
    await until(() => tab.evaluate("document.querySelector('#account-dialog') !== null"), "account controls");
    if (!(await tab.evaluate(element("#account-dialog") + ".open"))) {
        await click(tab, "#sign-in");
    }
    await fill(tab, "#login-form", { email, password: role === "Admin" ? "987654321" : password });
    await text(tab, "#account-label", role);
}

async function register(tab, email, name, holder) {
    await click(tab, "#sign-in");
    await click(tab, "#show-register");
    const national = holder === "BUYER";
    const profile = {
        fullName: name, email, phone: "01011111000", identityType: national ? "NATIONAL_ID" : "PASSPORT",
        identityNumber: national ? "0000" + String(parseInt(nonce, 16)).padStart(10, "0") : "QA" + nonce,
        password, confirmPassword: password
    };
    if (national) {
        await fill(tab, "#register-form", { ...profile, confirmPassword: "123456780" });
        await text(tab, "#auth-status", "The password and confirmation must match.");
    }
    await fill(tab, "#register-form", profile);
    await text(tab, "#auth-status", "Account created");
    await login(tab, email, "Fan");
}

async function prepareFixtures(admin) {
    await login(admin, "admin@fanzone.test", "Admin");
    await until(() => admin.evaluate(element("#stadium-form [name=record]") + ".options.length > 1"),
        "admin stadium records");
    const stadium = { name: "Review Arena " + nonce, location: "Cairo, Egypt", capacity: 800 };
    await fill(admin, "#stadium-form", stadium);
    await text(admin, "#admin-status", "Stadium created.");
    const stadiumId = await admin.evaluate(element("#stadium-form [name=record]") + ".value");
    assert(stadiumId);
    await fill(admin, "#stadium-form", { ...stadium, location: "Giza, Egypt" });
    await text(admin, "#admin-status", "Stadium updated.");
    const fixtures = [];
    for (const branch of ["Approval", "Rejection"]) {
        await select(admin, "#match-form [name=record]", "");
        const homeTeam = "Review " + branch + " " + nonce;
        await fill(admin, "#match-form", {
            stadiumId, homeTeam, awayTeam: "Helwan Athletic", publishedAt: clock(-2), releaseAt: clock(-1),
            kickoffAt: clock(branch === "Approval" ? 720 : 744)
        });
        await text(admin, "#admin-status", "Match created.");
        const matchId = await admin.evaluate(element("#match-form [name=record]") + ".value");
        assert(matchId);
        if (branch === "Approval") {
            await fill(admin, "#match-form", { releaseAt: clock(-0.5) });
            await text(admin, "#admin-status", "Match updated.");
        }
        await select(admin, "#category-form [name=matchId]", matchId);
        await select(admin, "#category-form [name=record]", "");
        await fill(admin, "#category-form", { standKey: "west", name: "West Stand", priceEgp: 420, capacity: 18 });
        await text(admin, "#admin-status", "Category created.");
        const categoryId = await admin.evaluate(element("#category-form [name=record]") + ".value");
        assert(categoryId);
        fixtures.push({ matchId, categoryId, homeTeam });
    }
    await fill(admin, "#category-form", { priceEgp: 425, capacity: 20 });
    await text(admin, "#admin-status", "Category updated.");
    assert(await admin.evaluate("!document.querySelector('#import-feed, #audit-log, #role-panel, [name=marketingConsent]')"));
    await screen(admin, "phase-2-admin", "#admin");
    console.log("PASS  Admin created and edited stadiums, matches, release schedules and categories; retired controls absent");
    return fixtures;
}

async function reserve(buyer, fixture) {
    await buyer.send("Page.bringToFront");
    await click(buyer, ".match-card[data-match-id=" + quoted(fixture.matchId) + "]");
    await text(buyer, "#match-title", fixture.homeTeam);
    await until(() => buyer.evaluate(element("#stadium-viewport") + ".dataset.renderer === 'webgl'"),
        "the preserved 3D stadium");
    await click(buyer, "[data-category-id=" + quoted(fixture.categoryId) + "]");
    assert.equal(await buyer.evaluate(element("#stadium-viewport") + ".dataset.view"), "pitch");
    await click(buyer, "#reserve-action");
    await fill(buyer, "#friend-form", { email: friendEmail });
    await text(buyer, "#selected-holders", "Demo Friend");
    await click(buyer, "#confirm-hold");
    const card = await until(() => buyer.evaluate(`Array.from(document.querySelectorAll('[data-reservation-id]'))
        .find(card => card.textContent.includes(${quoted(fixture.homeTeam)}))?.id`), "the new hold from the API");
    const selector = "#" + card;
    const timer = await buyer.evaluate(element(selector + " .countdown") + ".textContent");
    assert.match(timer, /^(10:00|9:5[0-9]) left$/);
    await until(() => buyer.evaluate(element(selector + " .countdown") + ".textContent !== " + quoted(timer)),
        "the countdown to tick");
    await click(buyer, selector + " [data-hold-action=checkout]");
    await text(buyer, selector, "Every friend must approve");
    await click(buyer, selector + " [data-hold-action=request]");
    await text(buyer, selector, "Awaiting approval");
    return selector;
}

async function invitation() {
    return until(async () => {
        const { messages } = await (await fetch(new URL("/api/v1/messages", mail))).json();
        for (const message of messages) {
            if (message.Subject === "FanZone friend authorization requested" &&
                message.To.some(address => address.Address === friendEmail)) {
                const detail = await (await fetch(new URL("/api/v1/message/" + message.ID, mail))).json();
                const url = detail.Text.match(/https:\/\/localhost:\d+\/\?authorization=[a-z0-9-]+#workspace/)?.[0];
                if (url) {
                    return new URL(url);
                }
            }
        }
        return null;
    }, "the real Mailpit invitation link");
}

await withChrome(async (admin, newTab) => {
    await open(admin);
    const [approval, rejection] = await prepareFixtures(admin);
    const buyer = await newTab();
    const friend = await newTab();
    await open(buyer);
    await open(friend);
    await register(buyer, buyerEmail, "Demo Buyer", "BUYER");
    await register(friend, friendEmail, "Demo Friend", "FRIEND");
    assert(await buyer.evaluate(element("#admin") + ".hidden"), "Fans should not see admin forms.");
    console.log("PASS  National ID and passport registration, password confirmation, and role-specific browser sign-in");

    const hold = await reserve(buyer, approval);
    await screen(buyer, "phase-2-hold", "#workspace");
    const link = await invitation();
    await friend.send("Page.navigate", { url: link.href });
    const request = "#authorization-" + link.searchParams.get("authorization");
    await text(friend, request, approval.homeTeam);
    await until(() => friend.evaluate("document.activeElement.id === " + quoted(request.slice(1))),
        "invitation target focus");
    await screen(friend, "phase-2-friend", "#workspace");
    const decisionStart = performance.now();
    await click(friend, request + " [data-decision=APPROVED]");
    await text(friend, "#booking-status", "Request approved.");
    await buyer.send("Page.bringToFront");
    await text(buyer, hold, "Approved");
    console.log("QAS-05 automated path: email link and approval (2 actions), buyer feedback " +
        (performance.now() - decisionStart).toFixed(1) + " ms");
    await click(buyer, hold + " [data-hold-action=checkout]");
    await text(buyer, "h1", "Complete your booking");
    await open(buyer);
    console.log("PASS  3D category selection, ten-minute hold, pending approval blocked checkout, email link and approval enabled checkout");

    const rejectedHold = await reserve(buyer, rejection);
    await click(friend, "#refresh-bookings");
    const rejectedRequest = await until(() => friend.evaluate(`Array.from(document.querySelectorAll('[data-authorization-id]'))
        .find(card => card.textContent.includes(${quoted(rejection.homeTeam)}))?.id`), "the rejection request");
    await click(friend, "#" + rejectedRequest + " [data-decision=REJECTED]");
    await text(friend, "#booking-status", "Request rejected.");
    await buyer.send("Page.bringToFront");
    await text(buyer, rejectedHold, "Rejected");
    await click(buyer, rejectedHold + " [data-hold-action=checkout]");
    await text(buyer, rejectedHold, "A friend rejected");
    await screen(buyer, "phase-2-rejected", "#workspace");
    await click(buyer, "#sign-out");
    await until(() => buyer.evaluate(element("#workspace") + ".hidden && !" + element("#sign-in") + ".hidden"),
        "signed-out browser state");
    assert.deepEqual([...admin.uncaught, ...buyer.uncaught, ...friend.uncaught], []);
    console.log("PASS  Friend rejection blocked checkout, and logout cleared the browser’s booking state");

    for (const fixture of [approval, rejection]) {
        await select(admin, "#match-form [name=record]", fixture.matchId);
        await fill(admin, "#match-form", { publishedAt: clock(24), releaseAt: clock(48) });
        await until(() => admin.evaluate(element("#match-select") + ".querySelector(" +
            quoted("option[value=" + quoted(fixture.matchId) + "]") + ") === null"), "the test fixture to be unpublished");
    }

});
