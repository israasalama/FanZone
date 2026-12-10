import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, withChrome } from "./browser.mjs";

const site = new URL(process.env.FANZONE_URL || "https://localhost:8443/");
const source = selector => `document.querySelector(${JSON.stringify(selector)})`;
const viewport = source("#stadium-viewport");
const mount = source("#stadium-canvas");
const ready = viewport + "?.dataset.renderer === 'webgl'";

async function screenshot(tab, name) {
    if (!process.env.FANZONE_SCREENSHOTS) return;
    const { data } = await tab.send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(process.env.FANZONE_SCREENSHOTS, "phase-4-" + name + ".png"), Buffer.from(data, "base64"));
}

async function shows(tab, expression, label) {
    return until(async () => {
        try {
            return await tab.evaluate(expression);
        } catch (error) {
            if (/execution context|Cannot find context|Inspected target navigated/i.test(error.message)) return false;
            throw error;
        }
    }, label);
}

async function size(tab, width, height, mobile = false) {
    await tab.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
}

await withChrome(async (tab, newTab) => {
    await size(tab, 1440, 1020);
    await tab.send("Page.navigate", { url: site.href });
    await shows(tab, source(".match-card[data-match-id=ahly-zamalek]") + " !== null", "the live match cards");
    assert.equal(await tab.evaluate("document.body.dataset.page"), "home");
    assert(await tab.evaluate("[...document.querySelectorAll('.sale-status')].some(badge => badge.textContent === 'Available')"));
    assert.match(await tab.evaluate(source(".match-card[data-match-id=ahly-zamalek]") + ".textContent"), /350 EGP/);
    assert.equal(await tab.evaluate("document.querySelectorAll('.featured-match').length"), 2);
    assert.match(await tab.evaluate(source(".match-card[data-match-id=masry-smouha]") + ".textContent"), /Sold out/);
    const upcoming = await tab.evaluate(`Array.from(document.querySelectorAll('.match-card')).find(card =>
        card.textContent.includes('Coming soon'))?.href`);
    assert(!tab.urls.has(new URL("/vendor/three/three.module.js", site).href), "The homepage initially defers the Three.js bundle");
    await shows(tab, "document.fonts.status === 'loaded'", "heading font");
    await screenshot(tab, "home");
    await tab.evaluate(source(".match-card[data-match-id=ahly-zamalek]") + ".click()");
    await shows(tab, "document.body.dataset.page === 'match' && " + ready, "match detail and WebGL");
    await shows(tab, "document.querySelectorAll('.stand').length === 4", "four API-driven stands");
    await screenshot(tab, "overhead");
    const performance = await tab.evaluate(`(() => { const c = ${mount}.querySelector('canvas');
        const gl = c.getContext('webgl2'); const driver = gl.getExtension('WEBGL_debug_renderer_info'); return {
        draws: Number(${mount}.dataset.drawCalls), tris: Number(${mount}.dataset.triangles),
        pixels: c.width * c.height, ratio: c.width / c.clientWidth,
        renderer: driver ? gl.getParameter(driver.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) }; })()`);
    assert(performance.draws > 0 && performance.draws < 450, JSON.stringify(performance));
    assert(performance.tris > 20000 && performance.tris < 300000, JSON.stringify(performance));
    assert(performance.ratio <= 1.41, JSON.stringify(performance));
    console.log("PASS  API-built match cards, lazy local Three.js, four stand choices and overhead budget " + JSON.stringify(performance));

    await tab.evaluate(source("#play-tunnel") + ".click()");
    await shows(tab, viewport + ".dataset.view === 'tunnel'", "cinematic tunnel");
    await screenshot(tab, "tunnel");
    await shows(tab, viewport + ".dataset.view === 'arrival'", "pitchside arrival");
    const frames = Number(await tab.evaluate(mount + ".dataset.tunnelFrames"));
    assert(frames >= 12, "The full-motion tunnel should render multiple distinct frames: " + frames);
    await screenshot(tab, "pitchside");
    await tab.evaluate(source('[data-category-id="ahly-zamalek-west"]') + ".click()");
    await shows(tab, viewport + ".dataset.view === 'pitch' && " + source("#reserve-action") + ".hidden === false", "spectator view and booking action");
    await shows(tab, mount + "?.dataset.cameraState === 'settled'", "the camera to settle");
    await screenshot(tab, "spectator");
    await tab.evaluate(source("#reserve-action") + ".click()");
    await shows(tab, source("#account-dialog") + ".open", "visitor sign-in from booking");
    await screenshot(tab, "signin");
    await tab.evaluate(source("#show-register") + ".click()");
    await shows(tab, "!" + source("#register-form") + ".hidden", "registration form");
    await screenshot(tab, "register");
    console.log("PASS  Cinematic tunnel arrival (" + frames + " draws), spectator preview, reservation sign-in and registration views");

    const phone = await newTab();
    await phone.send("Page.bringToFront");
    await size(phone, 390, 844, true);
    await phone.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const fixture = new URL("/?match=ahly-zamalek", site).href;
    await phone.send("Page.navigate", { url: fixture });
    await shows(phone, ready + " && document.querySelectorAll('.stand').length === 4", "mobile stadium");
    assert(await phone.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "Mobile fixture must fit the viewport.");
    await screenshot(phone, "mobile");
    assert.equal(await phone.evaluate(source("#play-tunnel") + `.click(); ${viewport}.dataset.view`), "arrival");
    await phone.send("Page.addScriptToEvaluateOnNewDocument", { source: `
        const context = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
            return type.startsWith('webgl') ? null : context.call(this, type, ...args);
        };`
    });
    await phone.send("Page.reload");
    await shows(phone, viewport + "?.dataset.renderer === 'fallback' && document.querySelectorAll('.stand').length === 4", "2D map and live categories");
    await phone.evaluate(source('[data-category-id="ahly-zamalek-east"]') + ".click()");
    assert.equal(await phone.evaluate(viewport + ".dataset.stand"), "east");
    assert.equal(await phone.evaluate(source("#reserve-action") + ".hidden"), false);
    await screenshot(phone, "fallback");
    await phone.send("Page.navigate", { url: site.href });
    await shows(phone, source(".match-card[data-match-id=ahly-zamalek]") + " !== null && document.body.dataset.page === 'home'", "mobile homepage");
    assert(await phone.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "Mobile homepage must fit the viewport.");
    await screenshot(phone, "mobile-home");
    if (upcoming) {
        await phone.send("Page.navigate", { url: upcoming });
        await shows(phone, source("#fixture-state") + "?.textContent === 'Tickets coming soon'", "future release fixture");
        await shows(phone, "document.querySelectorAll('.stand').length > 0", "upcoming fixture ticket categories");
        await phone.evaluate(source(".stand") + ".click()");
        assert(await phone.evaluate(source("#reserve-action") + ".disabled"), "An upcoming match cannot start a reservation.");
        console.log("PASS  The locally scheduled fixture shows its release status and blocks booking before sale");
    }
    assert.deepEqual([...tab.uncaught, ...phone.uncaught], []);
    assert([...tab.urls, ...phone.urls].every(url => new URL(url).origin === site.origin), "Every requested site resource comes from localhost.");
    console.log("PASS  Mobile layout, direct reduced-motion arrival and selectable 2D fallback without external requests");
});
