import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { until, withChrome } from "./browser.mjs";

const site = new URL(process.env.FANZONE_URL);
const expected = {
    "Abo Qir Fertilizers": "abu_qir.png",
    "Al Ahly FC": "ahly.png",
    "Bank El Ahly": "bank_ahly.png",
    "Cleopatra FC": "ceramica.png",
    "El Gouna FC": "gouna.png",
    "El Masry SC": "masry.png",
    "El Mokawloon SC": "mokawloon.png",
    "El Sharkia Enppi FC": "sharkia_enppi.png",
    "Ghazl El Mahalla": "ghazl_mahalla.png",
    "Ittihad Alexandria SC": "ittihad.png",
    "Modern Sport Club": "modern_sport.png",
    "Petrol Asyut": "asyut_petroleum.png",
    "Pyramids FC": "pyramids.png",
    "Qanah FC": "canal.png",
    "Smouha SC": "smouha.png",
    "Suez Petrojet FC": "petrojet.png",
    "Tala'ea El Gaish": "talaea_gaish.png",
    "Wadi Degla FC": "wadi_degla.png",
    "Zamalek SC": "zamalek.png",
    "Zed FC": "zed.png"
};

await withChrome(async tab => {
    const present = (expression, label) => until(async () => {
        try {
            return await tab.evaluate(expression);
        } catch (error) {
            if (/execution context|Cannot find context|Inspected target navigated/i.test(error.message)) return false;
            throw error;
        }
    }, label);
    const click = selector => tab.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const pair = async (selector, label) => {
        const query = JSON.stringify(selector + " .club-crest img");
        await present(`[...document.querySelectorAll(${query})].filter(img => img.complete && img.naturalWidth).length === 2`, label);
        assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll(${query})].map(img => img.dataset.logo)`), ["ahly.png", "zamalek.png"]);
    };
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await tab.send("Page.navigate", { url: site.href });
    await present(`[...document.querySelectorAll(".match-card .club-crest img")].filter(img => img.complete && img.naturalWidth).length >= 22`, "seeded catalogue logos");
    const actual = await tab.evaluate(`Object.fromEntries([...document.querySelectorAll(".match-card .club-crest img")]
        .map(img => [img.alt.replace(/ crest$/, ""), new URL(img.src).pathname]))`);
    assert.deepEqual(actual, Object.fromEntries(Object.entries(expected).map(([name, file]) => [name, "/assets/club-logos/" + file])));
    assert(await tab.evaluate(`[...document.querySelectorAll(".match-card .club-crest img")].every(img => getComputedStyle(img).objectFit === "contain")`));
    const fallback = await tab.send("Runtime.evaluate", {
        expression: `(async () => {
            const {clubLogo} = await import("/club-logos.js");
            const known = clubLogo(" AL_AHLY  FC ", "home");
            const localPath = known.querySelector("img").dataset.logo;
            known.querySelector("img").dispatchEvent(new Event("error"));
            return [localPath, !!known.querySelector(".team-mark"), !!clubLogo("Other club", "away").querySelector(".team-mark")];
        })()`,
        awaitPromise: true, returnByValue: true
    });
    assert.deepEqual(fallback.result.value, ["ahly.png", true, true]);
    console.log("PASS  All 20 named crests loaded locally with the expected URLs and contain sizing; unknown and failed images use monogram fallbacks");

    const nonce = randomUUID().replaceAll("-", "").slice(0, 10);
    const email = "crest-" + nonce + "@fanzone.test";
    const password = "123456789";
    const account = { fullName: "Crest QA Fan", email, phone: "01000001722", identityType: "PASSPORT",
        identityNumber: "Crest" + nonce, password, confirmPassword: password };
    const registered = await tab.send("Runtime.evaluate", {
        expression: `(async () => {
            const response = await fetch("/api/v1/auth/register", {
                method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(${JSON.stringify(account)})
            });
            return response.status;
        })()`,
        awaitPromise: true, returnByValue: true
    });
    assert.equal(registered.result.value, 201);
    await tab.send("Page.navigate", { url: new URL("?match=ahly-zamalek", site).href });
    await pair(".fixture-badges", "fixture detail crests");
    await present('document.querySelector("#stadium-viewport").dataset.renderer === "webgl"', "WebGL stadium");
    await click("#sign-in");
    await present('document.querySelector("#account-dialog").open', "shared login form");
    await tab.evaluate(`(() => {const form=document.querySelector("#login-form");
        form.elements.email.value=${JSON.stringify(email)}; form.elements.password.value=${JSON.stringify(password)};
        form.requestSubmit(form.querySelector("button[type=submit]"));})()`);
    await present('document.querySelector("#account-label").textContent.includes("Crest QA Fan")', "authenticated Fan");
    await click('[data-category-id="ahly-zamalek-west"]');
    await click("#reserve-action");
    await pair("#hold-summary", "booking summary crests");
    await click("#confirm-hold");
    await pair("#reservations", "reservation card crests");
    await click('[data-hold-action="checkout"]');
    await pair("#payment-fixture", "checkout crests");
    assert.equal(await tab.evaluate('document.querySelector(".payment-gateway .muted").textContent'), "Demo checkout — no real charges.");
    await click('[data-scenario="SUCCEEDED"]');
    await present('!document.querySelector("#payment-tickets").hidden', "confirmation and My Tickets link");
    await click("#payment-tickets");
    await pair(".ticket-cover", "digital ticket crests");
    await present('document.querySelector(".ticket-stub img")?.naturalWidth > 0', "original signed QR image");
    assert.deepEqual(tab.uncaught, []);
    assert([...tab.urls].filter(url => url.includes("/assets/club-logos/")).every(url => new URL(url).origin === site.origin));
    console.log("PASS  Fixture, WebGL stand selection, booking, checkout and digital ticket show the correct crests; signed QR and payment notice preserved");
});
