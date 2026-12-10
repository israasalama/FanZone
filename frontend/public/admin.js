import { api, busy, message, post } from "./api.js";

const cairo = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

function toLocal(timestamp) {
    return cairo.format(new Date(timestamp)).replace(" ", "T");
}

function toUtc(local) {
    const wallTime = Date.parse(local + "Z");
    let time = wallTime;
    for (let attempt = 0; attempt < 3; attempt++) {
        const difference = wallTime - Date.parse(toLocal(time) + "Z");
        if (difference === 0) {
            return new Date(time).toISOString();
        }
        time += difference;
    }
    throw new Error("Choose a valid Cairo date and time.");
}

export function adminControls(refreshCatalogue) {
    const panel = document.querySelector("#admin");
    const status = document.querySelector("#admin-status");
    const stadiumForm = document.querySelector("#stadium-form");
    const matchForm = document.querySelector("#match-form");
    const categoryForm = document.querySelector("#category-form");
    const gateway = document.querySelector("#gateway-toggle");
    const gatewayStatus = document.querySelector("#gateway-status");
    let viewer;
    let stadiums = [];
    let matches = [];
    let gatewayAvailable;

    async function updateGateway(change = false) {
        try {
            const state = change ? await post("/payments/gateway", { available: !gatewayAvailable })
                : await api("/payments/gateway");
            gatewayAvailable = state.available;
            gatewayStatus.textContent = gatewayAvailable ? "Available" : "Simulated outage in progress";
            gateway.textContent = gatewayAvailable ? "Simulate outage" : "Restore gateway";
            gateway.disabled = false;
        } catch (error) {
            gatewayStatus.textContent = error.message;
        }
    }

    gateway.addEventListener("click", () => busy(gateway, () => updateGateway(true)));

    function field(form, name) {
        return form.elements.namedItem(name);
    }

    function options(select, records, describe, empty) {
        const previous = select.value;
        const choices = empty ? [new Option(empty, "")] : [];
        for (const item of records) {
            choices.push(new Option(describe(item), item.id));
        }
        select.replaceChildren(...choices);
        if (choices.some(choice => choice.value === previous)) {
            select.value = previous;
        }
    }

    function loadStadium() {
        const selected = stadiums.find(item => item.id === field(stadiumForm, "record").value);
        for (const key of ["name", "location", "capacity"]) {
            field(stadiumForm, key).value = selected?.[key] ?? "";
        }
    }

    function loadMatch() {
        const selected = matches.find(item => item.id === field(matchForm, "record").value);
        field(matchForm, "stadiumId").value = selected?.stadium.id ?? stadiums[0]?.id ?? "";
        for (const key of ["homeTeam", "awayTeam"]) {
            field(matchForm, key).value = selected?.[key] ?? "";
        }
        for (const key of ["publishedAt", "releaseAt", "kickoffAt"]) {
            field(matchForm, key).value = selected ? toLocal(selected[key]) : "";
        }
    }

    function categoryRecords() {
        return matches.find(item => item.id === field(categoryForm, "matchId").value)?.categories ?? [];
    }

    function loadCategory() {
        const selected = categoryRecords().find(item => item.id === field(categoryForm, "record").value);
        for (const key of ["name", "priceEgp", "capacity"]) {
            field(categoryForm, key).value = selected?.[key] ?? "";
        }
        field(categoryForm, "standKey").value = selected?.standKey ?? "west";
    }

    function changeCategoryMatch() {
        options(field(categoryForm, "record"), categoryRecords(), item => item.name, "New category");
        loadCategory();
    }

    field(stadiumForm, "record").addEventListener("change", loadStadium);
    field(matchForm, "record").addEventListener("change", loadMatch);
    field(categoryForm, "matchId").addEventListener("change", changeCategoryMatch);
    field(categoryForm, "record").addEventListener("change", loadCategory);

    async function reload(preserveForms = false) {
        const actor = viewer;
        const [rooms, fixtures] = await Promise.all([
            api("/admin/stadiums"), api("/admin/matches")
        ]);
        if (actor !== viewer) {
            return;
        }
        stadiums = rooms.stadiums;
        matches = fixtures.matches;
        const title = match => match.homeTeam + " vs " + match.awayTeam;
        options(field(stadiumForm, "record"), stadiums, item => item.name, "New stadium");
        options(field(matchForm, "record"), matches, title, "New match");
        options(field(matchForm, "stadiumId"), stadiums, item => item.name);
        options(field(categoryForm, "matchId"), matches, title);
        options(field(categoryForm, "record"), categoryRecords(), item => item.name, "New category");
        if (!preserveForms) {
            loadStadium();
            loadMatch();
            loadCategory();
        }
    }

    function registerForm(form, collection, singular, normalize, render) {
        form.addEventListener("submit", event => {
            event.preventDefault();
            busy(event.submitter, async () => {
                try {
                    const values = Object.fromEntries(new FormData(form));
                    const id = values.record;
                    delete values.record;
                    normalize(values);
                    const saved = await api("/admin/" + collection + (id ? "/" + id : ""), {
                        method: id ? "PUT" : "POST", body: values
                    });
                    await reload(true);
                    field(form, "record").value = saved.id;
                    render();
                    message(status, singular + (id ? " updated." : " created."));
                    await refreshCatalogue();
                } catch (error) {
                    message(status, error.message, true);
                }
            });
        });
    }

    registerForm(stadiumForm, "stadiums", "Stadium", body => { body.capacity = Number(body.capacity); }, loadStadium);
    registerForm(matchForm, "matches", "Match", body => {
        for (const key of ["publishedAt", "releaseAt", "kickoffAt"]) {
            body[key] = toUtc(body[key]);
        }
    }, loadMatch);
    registerForm(categoryForm, "categories", "Category", body => {
        body.capacity = Number(body.capacity);
        body.priceEgp = Number(body.priceEgp);
    }, loadCategory);
    function setViewer(user) {
        viewer = user;
        message(status);
        panel.hidden = user?.role !== "ADMIN";
        if (!panel.hidden) {
            reload().catch(error => message(status, error.message, true));
            updateGateway();
        }
    }

    return { setViewer };
}
