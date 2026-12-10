import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, withChrome } from "./browser.mjs";

const site = new URL(process.env.FANZONE_URL);
const screenshots = process.env.FANZONE_SCREENSHOTS;
const mount = "document.querySelector('#stadium-canvas')";
const viewport = "document.querySelector('#stadium-viewport')";
const settled = `${mount}?.dataset.cameraState === 'settled'`;
const derby = "?match=ahly-zamalek";

async function capture(tab, name) {
    if (screenshots) {
        const { data } = await tab.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        await writeFile(join(screenshots, name + ".png"), Buffer.from(data, "base64"));
    }
}

function wait(tab, expression, name) {
    return until(async () => {
        try {
            return await tab.evaluate(expression);
        } catch (error) {
            if (error.message.includes("context")) return false;
            throw error;
        }
    }, name);
}

async function frameSample(tab, duration, start = "") {
    const response = await tab.send("Runtime.evaluate", {
        awaitPromise: true, returnByValue: true,
        expression: `new Promise(resolve => {
            ${start}
            const node = ${mount};
            const began = performance.now();
            const first = Number(node.dataset.framesRendered);
            let previous = first;
            let lastDraw = began;
            let callbacks = 0;
            const drawIntervals = [];
            function sample(now) {
                callbacks++;
                const frame = Number(node.dataset.framesRendered);
                if (frame !== previous) {
                    if (previous !== first) drawIntervals.push(now - lastDraw);
                    previous = frame;
                    lastDraw = now;
                }
                if (now - began < ${duration}) {
                    requestAnimationFrame(sample);
                    return;
                }
                const seconds = (now - began) / 1000;
                drawIntervals.sort((a, b) => a - b);
                const p95 = drawIntervals[Math.max(0, Math.ceil(drawIntervals.length * .95) - 1)] ?? null;
                resolve({
                    seconds, renderedFrames: frame - first, drawFps: (frame - first) / seconds,
                    browserRafHz: callbacks / seconds, p95DrawIntervalMs: p95,
                    drawCalls: Number(node.dataset.drawCalls), triangles: Number(node.dataset.triangles)
                });
            }
            requestAnimationFrame(sample);
        })`
    });
    assert(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
    return response.result.value;
}

await withChrome(async tab => {
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1020, deviceScaleFactor: 1, mobile: false });
    await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: `
        window.fanzoneRenderErrors = [];
        const logError = console.error;
        console.error = (...args) => {
            if (args.some(arg => /Shader Error|WebGLProgram|VALIDATE_STATUS/i.test(String(arg)))) {
                window.fanzoneRenderErrors.push(args.map(String).join(" "));
            }
            logError.apply(console, args);
        };
    ` });
    await tab.send("Page.navigate", { url: site.href });
    await wait(tab, "document.querySelectorAll('.match-card').length === 11 && document.fonts.status === 'loaded'", "all cards");
    assert.equal(await tab.evaluate("new Set([...document.querySelectorAll('.match-team')].map(node => node.textContent)).size"), 20);
    await capture(tab, "01-homepage");

    await tab.send("Page.navigate", { url: new URL(derby, site).href });
    await wait(tab, `${viewport}?.dataset.renderer === 'webgl' && Number(${mount}.dataset.framesRendered) > 9`, "loaded overhead view");
    await capture(tab, "04-overhead-stadium");
    const gpu = await tab.evaluate(`(() => {
        const canvas = ${mount}.querySelector("canvas");
        const gl = canvas.getContext("webgl2");
        const debug = gl.getExtension("WEBGL_debug_renderer_info");
        return { renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
            canvas: [canvas.width, canvas.height], ratio: canvas.width / canvas.clientWidth };
    })()`);
    const overhead = await frameSample(tab, 2600);

    await tab.evaluate("document.querySelector('#play-tunnel').click()");
    await wait(tab, `${mount}.dataset.cinematic === 'tunnel' && Number(${mount}.dataset.cameraProgress) > .075`, "tunnel step");
    await capture(tab, "02-stadium-tunnel");
    await wait(tab, `${mount}.dataset.cinematic === 'reveal' && Number(${mount}.dataset.cameraProgress) > .74`, "pitch reveal");
    await capture(tab, "03-pitch-reveal");
    await wait(tab, `${viewport}.dataset.view === 'arrival' && ${settled}`, "pitchside arrival");

    await tab.evaluate("document.querySelector('[data-category-id=ahly-zamalek-west]').click()");
    await wait(tab, `${settled} && ${viewport}.dataset.stand === 'west'`, "West Stand camera");
    await capture(tab, "05-spectator-view");
    const spectator = await frameSample(tab, 2600);
    await tab.evaluate("document.querySelector('[data-category-id=ahly-zamalek-north]').click()");
    await wait(tab, `${settled} && ${viewport}.dataset.stand === 'north'`, "North End camera");
    await capture(tab, "06-stadium-atmosphere");
    await frameSample(tab, 520);
    await capture(tab, "07-atmosphere-follow-up");

    const tunnel = await frameSample(tab, 5200, "document.querySelector('#play-tunnel').click();");
    await wait(tab, `${viewport}.dataset.view === 'arrival' && ${settled}`, "second tunnel arrival");
    console.log(JSON.stringify({ gpu, overhead, tunnel, spectator }, null, 2));
    assert(overhead.drawCalls < 300 && overhead.triangles < 180000, JSON.stringify(overhead));
    assert(overhead.renderedFrames > 15 && spectator.renderedFrames > 15 && tunnel.renderedFrames > 25);

    await tab.evaluate(`(() => {
        const spacer = document.createElement("div");
        spacer.id = "offscreen-test-spacer";
        spacer.style.height = innerHeight + "px";
        document.body.append(spacer);
        window.scrollTo(0, document.body.scrollHeight);
    })()`);
    await wait(tab, viewport + ".getBoundingClientRect().bottom <= 0", "stadium outside viewport");
    await frameSample(tab, 300);
    assert((await frameSample(tab, 340)).renderedFrames <= 1, "Offscreen ambient rendering did not pause");
    await tab.evaluate("document.querySelector('#offscreen-test-spacer').remove(); window.scrollTo(0, 0)");
    await wait(tab, viewport + ".getBoundingClientRect().top < innerHeight", "stadium again visible");
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await tab.evaluate("document.querySelector('#play-tunnel').click()");
    assert.equal(await tab.evaluate(viewport + ".dataset.view"), "arrival");
    await frameSample(tab, 200);
    assert((await frameSample(tab, 340)).renderedFrames <= 1, "Ambient rendering continued under reduced motion");
    assert.deepEqual(await tab.evaluate("window.fanzoneRenderErrors"), []);
    assert.deepEqual(tab.uncaught, []);
    console.log("PASS  Captures, 20 clubs, geometry budget, offscreen pause, reduced motion and shader checks");
});
