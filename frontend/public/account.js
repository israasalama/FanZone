import { api, busy, hasSession, message, post, setToken } from "./api.js";

export function clearLegacyGateStorage() {
    for (const key of Object.keys(localStorage)) {
        if (key.startsWith("fanzone-gate-v2-")) localStorage.removeItem(key);
    }
}

export function accountControls(onViewer) {
    const dialog = document.querySelector("#account-dialog");
    const login = document.querySelector("#login-form");
    const register = document.querySelector("#register-form");
    const status = document.querySelector("#auth-status");
    const enter = document.querySelector("#sign-in");
    const logout = document.querySelector("#sign-out");
    const label = document.querySelector("#account-label");
    const workspace = document.querySelector("#workspace-link");
    const admin = document.querySelector("#admin-link");
    const identityType = register.elements.namedItem("identityType");
    const identityNumber = register.elements.namedItem("identityNumber");

    function updateDocument() {
        const national = identityType.value === "NATIONAL_ID";
        document.querySelector("#identity-label").textContent = national ? "National ID number" : "Passport number";
        document.querySelector("#identity-hint").textContent = national
            ? "Use a synthetic 14-digit national ID for this demonstration."
            : "Use a synthetic passport number with 5 to 20 letters or digits.";
        identityNumber.pattern = national ? "[0-9]{14}" : "[A-Za-z0-9]{5,20}";
        identityNumber.maxLength = national ? 14 : 20;
        identityNumber.inputMode = national ? "numeric" : "text";
    }

    function showMode(registration) {
        document.querySelector("#account-dialog-title").textContent = registration ? "Create a fan account" : "Sign in";
        login.hidden = registration;
        register.hidden = !registration;
        if (registration) updateDocument();
        document.querySelector("#show-login").setAttribute("aria-pressed", String(!registration));
        document.querySelector("#show-register").setAttribute("aria-pressed", String(registration));
        message(status);
    }

    function open() {
        showMode(false);
        if (!dialog.open) {
            dialog.showModal();
            login.elements.namedItem("email").focus();
        }
    }

    function change(user) {
        enter.hidden = Boolean(user);
        logout.hidden = !user;
        label.hidden = !user;
        label.textContent = user ? user.name + " · " + user.role[0] + user.role.slice(1).toLowerCase() : "";
        workspace.hidden = user?.role !== "FAN";
        admin.hidden = user?.role !== "ADMIN";
        onViewer(user);
    }

    enter.addEventListener("click", open);
    logout.addEventListener("click", () => busy(logout, async () => {
        try {
            await post("/auth/logout");
        } catch (error) {
            if (error.status !== 401) {
                label.textContent = "Sign-out failed. Try again.";
                return;
            }
        }
        setToken(null);
        change(null);
    }));
    document.querySelector("#show-login").addEventListener("click", () => showMode(false));
    document.querySelector("#show-register").addEventListener("click", () => showMode(true));
    identityType.addEventListener("change", updateDocument);

    login.addEventListener("submit", event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(login));
        busy(event.submitter, async () => {
            try {
                const result = await post("/auth/login", values);
                setToken(result.token);
                login.reset();
                dialog.close();
                change(result.user);
            } catch (error) {
                message(status, error.message, true);
            }
        });
    });
    register.addEventListener("submit", event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(register));
        if (values.password !== values.confirmPassword) {
            message(status, "The password and confirmation must match.", true);
            register.elements.namedItem("confirmPassword").focus();
            return;
        }
        busy(event.submitter, async () => {
            try {
                await post("/auth/register", values);
                register.reset();
                showMode(false);
                login.elements.namedItem("email").value = values.email;
                login.elements.namedItem("password").focus();
                message(status, "Account created. Sign in to continue.");
            } catch (error) {
                message(status, error.message, true);
            }
        });
    });

    async function restore() {
        if (hasSession()) {
            try {
                change(await api("/auth/me"));
                return;
            } catch (error) {
                if (error.status === 401) {
                    setToken(null);
                }
            }
        }
        change(null);
    }

    return { open, restore };
}
