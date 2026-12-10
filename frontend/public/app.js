import { api } from "./api.js";
import { accountControls, clearLegacyGateStorage } from "./account.js";
import { adminControls } from "./admin.js";
import { bookingControls } from "./booking.js";
import { clubLogo } from "./club-logos.js";

const elements = {
    fixture: document.querySelector("#fixture"),
    meta: document.querySelector("#fixture-meta"),
    home: document.querySelector("#home-team"),
    away: document.querySelector("#away-team"),
    venue: document.querySelector("#venue-label"),
    viewport: document.querySelector("#stadium-viewport"),
    canvas: document.querySelector("#stadium-canvas"),
    categories: document.querySelector("#categories"),
    reset: document.querySelector("#overview"),
    tunnel: document.querySelector("#play-tunnel"),
    label: document.querySelector("#view-label"),
    hint: document.querySelector("#viewer-hint"),
    selection: document.querySelector("#selection-note"),
    matches: document.querySelector("#match-select"),
    matchCards: document.querySelector("#match-cards"),
    catalogueNote: document.querySelector("#catalogue-note"),
    saleStatus: document.querySelector("#fixture-state")
};

const colors = {
    west: "#ff6177",
    east: "#ffc17f",
    north: "#79d6ca",
    south: "#b6a6ed"
};
const number = new Intl.NumberFormat("en-EG");
const kickoff = new Intl.DateTimeFormat("en-EG", {
    timeZone: "Africa/Cairo",
    weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit"
});
const shortDay = new Intl.DateTimeFormat("en-EG", { timeZone: "Africa/Cairo", month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat("en-EG", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" });
const overviewHint = "Drag to orbit · Scroll or pinch to zoom · Select a stand";
const initialQuery = new URLSearchParams(location.search);
const featuredFixtures = new Set(["ahly-zamalek", "ahly-pyramids"]);
setPage(initialQuery.has("match") || location.hash === "#stadium" ? "match" : "home");

const stands = new Map();
let stadium;
let fixtures = [];
let currentMatch;
let activeKey;
let catalogueGeneration = 0;

const booking = bookingControls({ signIn: () => account.open(), refreshMatches });
const admin = adminControls(refreshMatches);
clearLegacyGateStorage();
const account = accountControls(user => {
    if (user?.role === "GATE_WORKER") {
        location.replace("/gate.html");
        return;
    }
    booking.setViewer(user);
    admin.setViewer(user);
    if (!user && (initialQuery.has("authorization") || initialQuery.has("signin"))) {
        account.open();
    }
});

function setPage(page) {
    document.body.dataset.page = page;
    const skip = document.querySelector("#skip-link");
    skip.href = page === "match" ? "#stadium" : "#match-catalogue";
    skip.textContent = page === "match" ? "Skip to stadium" : "Skip to matches";
}

function textSpan(className, text) {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    return span;
}

function renderCatalogue(matches) {
    const featuredFirst = [...matches].sort((left, right) =>
        Number(featuredFixtures.has(right.id)) - Number(featuredFixtures.has(left.id)));
    const cards = featuredFirst.map(match => {
        const card = document.createElement("a");
        const date = new Date(match.kickoffAt);
        const prices = match.categories.filter(category => category.remaining > 0).map(category => category.priceEgp);
        const status = match.salesOpen ? (prices.length ? "Available" : "Sold out") : "Coming soon";
        const dateInfo = document.createElement("time");
        dateInfo.dateTime = match.kickoffAt;
        dateInfo.textContent = shortDay.format(date) + " · " + time.format(date);
        const meta = document.createElement("div");
        meta.className = "match-card-top";
        const badge = textSpan("sale-status", status);
        badge.dataset.state = match.salesOpen && prices.length ? "open" : "closed";
        meta.append(badge, dateInfo);
        const teams = document.createElement("div");
        teams.className = "match-card-teams";
        for (const [side, name] of [["home", match.homeTeam], ["away", match.awayTeam]]) {
            const row = document.createElement("div");
            row.append(clubLogo(name, side), textSpan("match-team", name));
            teams.append(row);
        }
        const foot = document.createElement("div");
        foot.className = "match-card-foot";
        const detail = prices.length && match.salesOpen ? "From " + number.format(Math.min(...prices)) + " EGP" : match.stadium.name;
        foot.append(textSpan("", detail), textSpan("card-action", match.salesOpen ? "View tickets ↗" : "View fixture ↗"));
        card.className = "match-card";
        card.href = "/?match=" + encodeURIComponent(match.id);
        card.dataset.matchId = match.id;
        if (featuredFixtures.has(match.id)) {
            card.append(textSpan("eyebrow", "Featured match"));
            card.classList.add("featured-match");
        }
        card.append(meta, teams, foot);
        return card;
    });
    elements.matchCards.replaceChildren(...cards);
    elements.catalogueNote.textContent = cards.length ? "Kickoff times in Cairo" : "No published fixtures are available.";
}

function showFixture(match) {
    const previousKey = currentMatch?.id === match.id ? activeKey : null;
    if (currentMatch && currentMatch.id !== match.id &&
            !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        elements.fixture.animate([{ opacity: .68, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }],
            { duration: 220, easing: "ease-out" });
    }
    if (!previousKey) {
        reset();
    }
    currentMatch = match;
    stands.clear();
    elements.categories.replaceChildren();
    elements.home.textContent = match.homeTeam;
    elements.away.textContent = match.awayTeam;
    document.querySelector("#versus").hidden = false;
    document.querySelector("#home-mark").replaceChildren(clubLogo(match.homeTeam, "home"));
    document.querySelector("#away-mark").replaceChildren(clubLogo(match.awayTeam, "away"));
    elements.venue.textContent = match.stadium.name;
    elements.saleStatus.textContent = match.salesOpen
        ? (match.categories.some(category => category.remaining > 0) ? "Tickets available" : "Sold out")
        : "Tickets coming soon";
    elements.meta.textContent = [
        match.stadium.name, match.stadium.location, kickoff.format(new Date(match.kickoffAt)) + " Cairo time",
        match.salesOpen ? null : "Available from " + kickoff.format(new Date(match.releaseAt))
    ].filter(Boolean).join(" · ");

    for (const category of match.categories) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "stand";
        button.dataset.categoryId = category.id;
        button.setAttribute("aria-pressed", "false");
        button.style.setProperty("--stand-color", colors[category.standKey] ?? "#ff6578");
        const swatch = textSpan("stand-swatch", "");
        swatch.setAttribute("aria-hidden", "true");
        const availability = !match.salesOpen ? "Sales not open" :
            (category.remaining === 0 ? "Sold out" : number.format(category.remaining) + " available");
        const details = document.createElement("span");
        details.append(textSpan("stand-name", category.name), textSpan("stand-availability", availability));
        button.append(swatch, details, textSpan("stand-price", number.format(category.priceEgp) + " EGP"));
        stands.set(category.standKey, { category, button, availability });
        button.addEventListener("click", () => selectStand(category.standKey));
        elements.categories.append(button);
    }
    if (previousKey && stands.has(previousKey)) {
        selectStand(previousKey, false);
    } else {
        booking.choose(match, null);
    }
    if (!stands.size) {
        elements.selection.textContent = "No ticket categories are available for this fixture.";
    } else if (!match.salesOpen) {
        elements.selection.textContent = "Ticket sales are closed for this fixture.";
    }
}

function selectStand(key, move = true) {
    const stand = stands.get(key);
    if (!stand) {
        return;
    }
    for (const [standKey, item] of stands) {
        item.button.setAttribute("aria-pressed", String(standKey === key));
    }
    activeKey = key;
    elements.viewport.dataset.stand = key;
    const hasView = move ? (stadium?.showStand(key) ?? false) : elements.viewport.dataset.view === "pitch";
    elements.viewport.dataset.view = hasView ? "pitch" : "category";
    elements.label.textContent = stand.category.name + (hasView ? " · Pitch view" : "");
    if (hasView) {
        elements.tunnel.hidden = false;
        elements.hint.textContent = "Drag to look around · Switch stands to compare views";
    }
    elements.selection.textContent = stand.category.name + " · " + stand.availability + " · "
        + number.format(stand.category.priceEgp) + " EGP per ticket.";
    booking.choose(currentMatch, stand.category);
}

function clearSelection() {
    activeKey = null;
    for (const { button } of stands.values()) {
        button.setAttribute("aria-pressed", "false");
    }
    delete elements.viewport.dataset.stand;
    elements.selection.textContent = "Prices are per ticket.";
    booking.choose(currentMatch, null);
}

function reset() {
    clearSelection();
    elements.viewport.dataset.view = "overview";
    elements.label.textContent = "Stadium overview";
    if (stadium) {
        elements.hint.textContent = overviewHint;
        elements.tunnel.hidden = false;
        stadium.reset();
    }
}

elements.reset.addEventListener("click", reset);
elements.tunnel.addEventListener("click", () => {
    clearSelection();
    elements.viewport.dataset.view = "tunnel";
    elements.tunnel.hidden = true;
    elements.label.textContent = "Players’ tunnel";
    elements.hint.textContent = "Walk from the tunnel to the touchline";
    stadium.playTunnel(() => {
        elements.viewport.dataset.view = "arrival";
        elements.label.textContent = "Pitchside";
        elements.hint.textContent = "Choose a stand for its spectator view";
        elements.tunnel.hidden = false;
    }, () => {
        elements.label.textContent = "Pitch reveal";
        elements.hint.textContent = "Approaching the touchline";
    });
});
elements.matches.addEventListener("change", () => {
    const selected = fixtures.find(match => match.id === elements.matches.value);
    if (selected) {
        const url = new URL(location.href);
        url.searchParams.set("match", selected.id);
        history.replaceState(null, "", url);
        setPage("match");
        showFixture(selected);
    }
});

async function refreshMatches() {
    const generation = ++catalogueGeneration;
    try {
        const { matches } = await api("/matches");
        if (generation !== catalogueGeneration) {
            return;
        }
        fixtures = matches;
        renderCatalogue(matches);
        const wanted = currentMatch?.id ?? new URLSearchParams(location.search).get("match");
        const selected = matches.find(match => match.id === wanted) ?? matches[0];
        elements.matches.replaceChildren(...matches.map(match =>
            new Option(match.homeTeam + " vs " + match.awayTeam, match.id)));
        elements.matches.disabled = !selected;
        if (!matches.length) {
            elements.matches.append(new Option("No published matches", ""));
            elements.meta.textContent = "No published fixtures are available.";
            currentMatch = undefined;
            stands.clear();
            elements.categories.replaceChildren();
            reset();
        } else {
            elements.matches.value = selected.id;
            showFixture(selected);
        }
    } catch (error) {
        console.warn("Unable to load fixtures.", error);
        elements.meta.textContent = "Fixture data is temporarily unavailable. Refresh to retry.";
        elements.catalogueNote.textContent = "Fixtures are temporarily unavailable. Refresh to retry.";
    } finally {
        if (generation === catalogueGeneration) {
            elements.fixture.setAttribute("aria-busy", "false");
            elements.matchCards.setAttribute("aria-busy", "false");
        }
    }
}

async function startStadium() {
    try {
        const { createStadium } = await import("/stadium/stadium.js");
        stadium = createStadium(elements.canvas, colors, selectStand, showFallback);
        elements.viewport.dataset.renderer = "webgl";
        elements.reset.hidden = false;
        elements.tunnel.hidden = false;
        elements.hint.textContent = overviewHint;
        if (activeKey) {
            selectStand(activeKey);
        }
    } catch (error) {
        console.warn("Stadium display is unavailable.", error);
        showFallback();
    }
}

function showFallback() {
    stadium = undefined;
    elements.canvas.replaceChildren();
    elements.viewport.dataset.renderer = "fallback";
    elements.reset.hidden = true;
    elements.tunnel.hidden = true;
    elements.hint.textContent = "2D stadium map · Choose a stand from the list";
    if (activeKey) selectStand(activeKey);
    else reset();
}

refreshMatches();
const visible = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
        visible.disconnect();
        startStadium();
    }
}, { rootMargin: "280px" });
visible.observe(elements.viewport);
account.restore();
