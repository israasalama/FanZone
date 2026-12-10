const sessionKey = "fanzone-session";

export function hasSession() {
    return Boolean(sessionStorage.getItem(sessionKey));
}

export function setToken(token) {
    if (token) {
        sessionStorage.setItem(sessionKey, token);
    } else {
        sessionStorage.removeItem(sessionKey);
    }
}

export async function api(path, { method = "GET", body, headers: additional = {} } = {}) {
    const headers = { Accept: "application/json", ...additional };
    const token = sessionStorage.getItem(sessionKey);
    if (token) {
        headers.Authorization = "Bearer " + token;
    }
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    const response = await fetch("/api/v1" + path, { method, headers, body: JSON.stringify(body) });
    const result = await response.json().catch(() => null);
    if (!response.ok || result === null) {
        const error = new Error(result?.message || "This service is temporarily unavailable.");
        error.status = response.status;
        error.code = result?.code;
        throw error;
    }
    return result;
}

export const post = (path, body = {}) => api(path, { method: "POST", body });

const number = new Intl.NumberFormat("en-EG", { maximumFractionDigits: 2 });
export const money = value => number.format(value) + " EGP";

export function node(tag, text = "", className = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) {
        element.className = className;
    }
    return element;
}

export function message(element, text = "", error = false) {
    element.textContent = text;
    element.dataset.error = String(error);
}

export async function busy(button, action) {
    button.disabled = true;
    try {
        return await action();
    } finally {
        button.disabled = false;
    }
}
