import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, withChrome } from "./browser.mjs";

const site = new URL(process.env.FANZONE_URL || "https://localhost:8443/");
site.searchParams.set("match", "ahly-zamalek");

await withChrome(async ({ send, evaluate, uncaught, urls }) => {
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await send("Page.navigate", { url: site.href });

    const viewport = "document.querySelector('#stadium-viewport')";
    const selected = "document.querySelector('.stand[aria-pressed=true]')";
    const isWebGL = viewport + "?.dataset.renderer === 'webgl' && document.querySelectorAll('.stand').length === 4";
    await until(() => evaluate(isWebGL), "WebGL and four API-loaded categories");
    assert.match(await evaluate("document.querySelector('#match-title').textContent"), /Al Ahly FC.*Zamalek SC/);
    assert.match(await evaluate("document.querySelector('[data-category-id=ahly-zamalek-south]').textContent"), /Sold out/);
    assert(urls.has(new URL("/api/v1/matches", site).href));
    assert(urls.has(new URL("/vendor/three/three.module.js", site).href));
    console.log("PASS  Chrome rendered WebGL and four Booking API categories from local assets");

    const rect = await evaluate("JSON.parse(JSON.stringify(" + viewport + ".getBoundingClientRect()))");
    const point = (x, y) => ({ x: Math.round(rect.x + rect.width * x), y: Math.round(rect.y + rect.height * y) });
    async function mouse(type, position, pressed = false, extra = {}) {
        await send("Input.dispatchMouseEvent", {
            type, ...position, button: pressed || type === "mouseReleased" ? "left" : "none",
            buttons: pressed ? 1 : 0, clickCount: 1, ...extra
        });
    }
    async function screenshot(clip) {
        const { data } = await send("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) });
        return data;
    }
    async function save(name) {
        if (process.env.FANZONE_SCREENSHOTS) {
            await writeFile(join(process.env.FANZONE_SCREENSHOTS, name), Buffer.from(await screenshot(), "base64"));
        }
    }

    await save("overview.png");
    const clip = { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 };
    const original = await screenshot(clip);
    await mouse("mousePressed", point(0.5, 0.5), true);
    await mouse("mouseMoved", point(0.65, 0.57), true);
    await mouse("mouseReleased", point(0.65, 0.57));
    const rotated = await screenshot(clip);
    assert.notEqual(rotated, original, "Dragging must move the camera.");
    await mouse("mouseWheel", point(0.5, 0.51), false, { deltaX: 0, deltaY: -145 });
    assert.notEqual(await screenshot(clip), rotated, "Scrolling must zoom the 3D model.");

    await evaluate("document.querySelector('#overview').click()");
    for (const coordinates of [[0.48, 0.23], [0.42, 0.283], [0.21, 0.54], [0.59, 0.81], [0.82, 0.55]]) {
        const target = point(...coordinates);
        await mouse("mouseMoved", target);
        await mouse("mousePressed", target, true);
        await mouse("mouseReleased", target);
        if (await evaluate(selected + "?.dataset.categoryId")) {
            break;
        }
    }
    assert.match(await evaluate(selected + "?.dataset.categoryId"), /^ahly-zamalek-/,
        "Clicking the 3D stands must select a Booking category.");
    assert.equal(await evaluate(viewport + ".dataset.view"), "pitch");
    console.log("PASS  Real pointer input rotated, zoomed and picked a stand in the 3D scene");

    await evaluate("document.querySelector('#overview').click()");
    assert.equal(await evaluate(viewport + ".dataset.view"), "overview");
    assert.equal(await evaluate(selected + " === null"), true);
    await evaluate("document.querySelector('[data-category-id=ahly-zamalek-east]').focus()");
    assert.equal(await evaluate("document.activeElement.dataset.categoryId"), "ahly-zamalek-east");
    const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...space });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...space });
    await until(() => evaluate(selected + "?.dataset.categoryId === 'ahly-zamalek-east'"), "keyboard selection");
    assert.match(await evaluate("document.querySelector('#view-label').textContent"), /East Stand.*Pitch view/);
    await save("pitch.png");
    console.log("PASS  Overview resets selection and keyboard activation opens the selected pitch view");

    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    await send("Emulation.setEmulatedMedia", { features: [] });
    const mobilePage = new URL(site);
    mobilePage.searchParams.set("view", "mobile-smoke");
    await send("Page.navigate", { url: mobilePage.href });
    await until(() => evaluate(isWebGL + " && window.innerWidth === 390 && location.search.includes('mobile-smoke')"),
        "mobile layout");
    assert(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "Mobile layout overflows.");
    const touch = await evaluate("(() => { const button = document.querySelector('[data-category-id=ahly-zamalek-north]');" +
        "button.scrollIntoView({block:'center'}); const box=button.getBoundingClientRect();" +
        "return {x:box.x+box.width/2,y:box.y+box.height/2}; })()");
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until(() => evaluate(selected + "?.dataset.categoryId === 'ahly-zamalek-north'"), "mobile tap selection");
    console.log("PASS  Mobile viewport fits and a touch tap selects a stand");

    await send("Page.addScriptToEvaluateOnNewDocument", { source:
        "const getCanvasContext=HTMLCanvasElement.prototype.getContext;" +
        "HTMLCanvasElement.prototype.getContext=function(type,...options){" +
        "return type.startsWith('webgl')?null:getCanvasContext.call(this,type,...options);};"
    });
    await send("Page.reload");
    await until(() => evaluate(viewport + "?.dataset.renderer === 'fallback'"), "fallback without WebGL");
    await until(() => evaluate("document.querySelector('[data-category-id=ahly-zamalek-west]') !== null"),
        "Booking categories in the fallback view");
    await evaluate("document.querySelector('[data-category-id=ahly-zamalek-west]').click()");
    assert.equal(await evaluate(selected + "?.dataset.categoryId"), "ahly-zamalek-west");
    assert.equal(await evaluate(viewport + ".dataset.view"), "category");
    assert.deepEqual(uncaught, []);
    assert([...urls].every(url => new URL(url).origin === site.origin),
        "Every requested site resource should come from the local server.");
    console.log("PASS  Category controls work without WebGL and the page requested no external resources");
});
