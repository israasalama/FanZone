const clubs = [
    ["Abo Qir Fertilizers", "abu_qir.png", "Abou Qir Fertilizers SC"],
    ["Al Ahly FC", "ahly.png", "Al Ahly SC"],
    ["Bank El Ahly", "bank_ahly.png", "National Bank of Egypt SC"],
    ["Cleopatra FC", "ceramica.png", "Ceramica Cleopatra FC"],
    ["El Gouna FC", "gouna.png"],
    ["El Masry SC", "masry.png", "Al Masry SC"],
    ["El Mokawloon SC", "mokawloon.png", "Arab Contractors FC"],
    ["El Sharkia Enppi FC", "sharkia_enppi.png", "Eastern Enppi SC"],
    ["Ghazl El Mahalla", "ghazl_mahalla.png", "Ghazl El Mahalla SC"],
    ["Ittihad Alexandria SC", "ittihad.png", "Al Ittihad Alexandria Club"],
    ["Modern Sport Club", "modern_sport.png", "Modern Sport FC"],
    ["Petrol Asyut", "asyut_petroleum.png", "Asyut Petroleum SC"],
    ["Pyramids FC", "pyramids.png"],
    ["Qanah FC", "canal.png", "El Qanah FC"],
    ["Smouha SC", "smouha.png"],
    ["Suez Petrojet FC", "petrojet.png", "Suez Petrojet SC"],
    ["Tala'ea El Gaish", "talaea_gaish.png", "Tala'ea El Gaish SC"],
    ["Wadi Degla FC", "wadi_degla.png", "Wadi Degla SC"],
    ["Zamalek SC", "zamalek.png"],
    ["Zed FC", "zed.png"]
];

function clubKey(name) {
    return name.normalize("NFKC").toLowerCase().replace(/['’]/g, "").trim().replace(/[\s_-]+/g, " ");
}

// Old labels can still appear on previously issued tickets. Display the stored label.
const logos = new Map(clubs.flatMap(([name, file, former]) =>
    (former ? [name, former] : [name]).map(label => [clubKey(label), file])));
const monograms = new Map([
    ["cleopatra fc", "CC"], ["el masry sc", "AM"], ["bank el ahly", "NB"], ["el sharkia enppi fc", "EE"],
    ["ittihad alexandria sc", "AI"], ["el mokawloon sc", "AC"], ["qanah fc", "EQ"], ["petrol asyut", "AP"]
]);

export function clubLogo(name, side) {
    const key = clubKey(name);
    const mark = document.createElement("span");
    mark.className = "club-crest";
    const showFallback = () => {
        const fallback = document.createElement("span");
        fallback.className = "team-mark team-" + side;
        fallback.textContent = monograms.get(key) ?? name.trim().split(/\s+/).slice(0, 2)
            .map(word => word[0]).join("").toUpperCase();
        fallback.setAttribute("aria-hidden", "true");
        mark.replaceChildren(fallback);
    };
    const file = logos.get(key);
    if (file) {
        const image = document.createElement("img");
        image.width = image.height = 64;
        image.alt = name + " crest";
        image.decoding = "async";
        image.dataset.logo = file;
        image.addEventListener("error", showFallback, { once: true });
        image.src = "/assets/club-logos/" + file;
        mark.append(image);
    } else {
        showFallback();
    }
    return mark;
}

export function renderMatchLabel(element, label) {
    if (element.dataset.matchLabel === label) return;
    element.dataset.matchLabel = label;
    const teams = label.split(" · ", 1)[0].split(/\s+vs\s+/i);
    if (teams.length !== 2 || teams.some(name => !name.trim())) {
        element.classList.remove("match-crest-label");
        element.textContent = label;
        return;
    }
    const pair = document.createElement("span");
    pair.className = "match-crest-pair";
    pair.append(clubLogo(teams[0], "home"), clubLogo(teams[1], "away"));
    const title = document.createElement("span");
    title.textContent = label;
    element.classList.add("match-crest-label");
    element.replaceChildren(pair, title);
}
