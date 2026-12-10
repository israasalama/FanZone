import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export async function until(read, label) {
    const stop = Date.now() + 25000;
    while (Date.now() < stop) {
        const value = await read();
        if (value) {
            return value;
        }
        await pause(120);
    }
    throw new Error("Timed out waiting for " + label);
}

function wire(socket) {
    let sequence = 0;
    const pending = new Map();
    const uncaught = [];
    const urls = new Set();
    socket.addEventListener("message", event => {
        const message = JSON.parse(event.data);
        if (message.id) {
            pending.get(message.id)?.(message);
        } else if (message.method === "Runtime.exceptionThrown") {
            uncaught.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
        } else if (message.method === "Network.requestWillBeSent") {
            urls.add(message.params.request.url);
        }
    });
    async function send(method, params = {}) {
        const id = ++sequence;
        let timer;
        const response = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Chrome command timed out: " + method)), 15000);
            pending.set(id, resolve);
        });
        try {
            socket.send(JSON.stringify({ id, method, params }));
            const message = await response;
            if (message.error) {
                throw new Error(method + ": " + message.error.message);
            }
            return message.result;
        } finally {
            clearTimeout(timer);
            pending.delete(id);
        }
    }
    async function evaluate(expression) {
        const result = await send("Runtime.evaluate", { expression, returnByValue: true });
        if (result.exceptionDetails) {
            throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        }
        return result.result.value;
    }
    return { send, evaluate, uncaught, urls };
}

export async function withChrome(test) {
    const project = process.env.FANZONE_TEST_PROJECT || "";
    if (!/^fanzone-test-[a-z0-9-]+$/.test(project)) {
        throw new Error("Set FANZONE_TEST_PROJECT to a dedicated fanzone-test-* Compose project.");
    }
    const config = fileURLToPath(new URL("../../compose.yaml", import.meta.url));
    const args = ["compose", "-f", config, "-p", project];
    const invoke = (...command) => execFileSync("docker", [...args, ...command], { encoding: "utf8", timeout: 20000 });
    const { volumes } = JSON.parse(invoke("config", "--format", "json"));
    for (const name of ["mysql-data", "rabbit-data", "frontend-tls"]) {
        if (volumes[name]?.external || volumes[name]?.name !== project + "_" + name) {
            throw new Error("Unsafe volume mapping for " + name);
        }
    }
    for (const [variable, service, target, protocol] of [
        ["FANZONE_URL", "frontend", "443", "https:"], ["FANZONE_MAIL_URL", "mailpit", "8025", "http:"]
    ]) {
        const url = new URL(process.env[variable] || "about:blank");
        if (url.hostname !== "localhost" || url.protocol !== protocol || ["8443", "8025"].includes(url.port) ||
                invoke("port", service, target).trim() !== "127.0.0.1:" + url.port) {
            throw new Error("Set " + variable + " to the running test project's localhost port.");
        }
    }
    const chrome = process.env.CHROME_PATH || join(process.env.ProgramFiles || "C:/Program Files",
        "Google", "Chrome", "Application", "chrome.exe");
    const profileRoot = await realpath(tmpdir());
    const profile = await mkdtemp(join(profileRoot, "fanzone-chrome-"));
    const graphics = process.env.FANZONE_NATIVE_GPU === "1" ? [] : ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"];
    const browser = spawn(chrome, [
        "--headless=new", "--remote-debugging-port=0", "--ignore-certificate-errors",
        ...graphics, "--disable-background-networking",
        "--disable-component-update", "--no-first-run", "--no-default-browser-check", "--disable-default-apps",
        "--user-data-dir=" + profile, "about:blank"
    ], { stdio: "ignore", windowsHide: true });
    const closed = once(browser, "close");
    const sockets = [];
    let launchFailure;
    browser.on("error", error => { launchFailure = error; });
    closed.catch(() => {});

    try {
        const port = await until(async () => {
            if (launchFailure) {
                throw launchFailure;
            }
            try {
                return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0];
            } catch (error) {
                if (error.code !== "ENOENT" && error.code !== "EBUSY") {
                    throw error;
                }
                return null;
            }
        }, "Chrome to start");
        const endpoint = "http://127.0.0.1:" + port;
        const page = async (create = false) => {
            const target = create
                ? await (await fetch(endpoint + "/json/new?about:blank", { method: "PUT" })).json()
                : (await (await fetch(endpoint + "/json/list")).json()).find(target => target.type === "page");
            const socket = new WebSocket(target.webSocketDebuggerUrl);
            sockets.push(socket);
            await new Promise((resolve, reject) => {
                socket.addEventListener("open", resolve, { once: true });
                socket.addEventListener("error", reject, { once: true });
            });
            const tab = wire(socket);
            await Promise.all(["Page.enable", "Runtime.enable", "Network.enable"].map(method => tab.send(method)));
            return tab;
        };
        await test(await page(), () => page(true));
    } finally {
        sockets.forEach(socket => socket.close());
        browser.kill();
        await Promise.race([closed.catch(() => {}), pause(3000)]);
        if (dirname(profile) === profileRoot && basename(profile).startsWith("fanzone-chrome-")) {
            await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 160 });
        }
    }
}
