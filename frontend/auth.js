const FREE_GENERATION_LIMIT = 10;
const API_URL = "http://localhost:3000";

const authElements = {
    authBox: document.getElementById("auth-box"),
    usernameInput: document.getElementById("auth-username"),
    emailInput: document.getElementById("auth-email"),
    passwordInput: document.getElementById("auth-password"),
    signUpButton: document.getElementById("signup-button"),
    signInButton: document.getElementById("signin-button"),
    logoutButton: document.getElementById("logout-button"),
    authMessage: document.getElementById("auth-message"),
    accountButton: document.getElementById("account-button"),
    accountSidebar: document.getElementById("account-sidebar"),
    accountOverlay: document.getElementById("account-overlay"),
    closeSidebarButton: document.getElementById(
        "close-sidebar-button"
    ),
    profileBox: document.getElementById("profile-box"),
    profileUsername: document.getElementById("profile-username"),
    profileEmail: document.getElementById("profile-email"),
    profilePlan: document.getElementById("profile-plan"),
    profileGenerations: document.getElementById(
        "profile-generations"
    ),
    upgradeBox: document.getElementById("upgrade-box"),
    proAccessCode: document.getElementById("pro-access-code"),
    redeemCodeButton: document.getElementById(
        "redeem-code-button"
    ),
    redeemMessage: document.getElementById("redeem-message"),
    generatorAccessMessage: document.getElementById(
        "generator-access-message"
    ),
    generateBulletsButton: document.getElementById(
        "generate-bullets-button"
    ),
    generateCoverLetterButton: document.getElementById(
        "generate-cover-letter-button"
    )
};

let currentUser = null;
let currentProfile = null;

function setMessage(element, message = "", type = "") {
    if (!element) {
        return;
    }

    element.textContent = message;
    element.className = "status-message";

    if (type) {
        element.classList.add(type);
    }
}

function isPro() {
    return (
        String(currentProfile?.plan || "").toLowerCase() === "pro"
    );
}

function updateGeneratorButtons() {
    const loggedIn = Boolean(currentUser);
    const used = Number(currentProfile?.generations_used) || 0;
    const limitReached =
        loggedIn && !isPro() && used >= FREE_GENERATION_LIMIT;

    if (authElements.generateBulletsButton) {
        authElements.generateBulletsButton.disabled =
            !loggedIn || limitReached;
    }

    if (authElements.generateCoverLetterButton) {
        authElements.generateCoverLetterButton.disabled =
            !loggedIn || !isPro();
    }

    if (authElements.generatorAccessMessage) {
        if (!loggedIn) {
            authElements.generatorAccessMessage.textContent =
                "Sign in to use the AI generator.";
        } else if (isPro()) {
            authElements.generatorAccessMessage.textContent =
                "Pro access active.";
        } else if (limitReached) {
            authElements.generatorAccessMessage.textContent =
                "You have used all 10 free generations.";
        } else {
            authElements.generatorAccessMessage.textContent =
                "Resume bullets are free. Cover letters require Pro.";
        }
    }
}

async function getAccessToken() {
    const {
        data: { session },
        error
    } = await supabaseClient.auth.getSession();

    if (error) {
        throw error;
    }

    return session?.access_token || null;
}

async function getProfile(userId) {
    const { data, error } = await supabaseClient
        .from("profiles")
        .select("username, plan, generations_used, created_at")
        .eq("id", userId)
        .single();

    if (error) {
        throw error;
    }

    return data;
}

function renderProfile() {
    if (!currentUser || !currentProfile) {
        updateGeneratorButtons();
        return;
    }

    const used =
        Number(currentProfile.generations_used) || 0;

    if (authElements.profileUsername) {
        authElements.profileUsername.textContent =
            currentProfile.username ||
            currentUser.user_metadata?.username ||
            currentUser.email?.split("@")[0] ||
            "User";
    }

    if (authElements.profileEmail) {
        authElements.profileEmail.textContent =
            currentUser.email || "No email";
    }

    if (authElements.profilePlan) {
        authElements.profilePlan.textContent =
            isPro() ? "Pro" : "Free";
        authElements.profilePlan.classList.toggle(
            "pro",
            isPro()
        );
    }

    if (authElements.profileGenerations) {
        authElements.profileGenerations.textContent = isPro()
            ? "Unlimited"
            : `${Math.max(
                  FREE_GENERATION_LIMIT - used,
                  0
              )} of ${FREE_GENERATION_LIMIT} remaining`;
    }

    if (authElements.upgradeBox) {
        authElements.upgradeBox.hidden = isPro();
    }

    updateGeneratorButtons();
}

function applyGenerationUsage(data) {
    if (!currentUser || !data) {
        return;
    }

    currentProfile = {
        ...(currentProfile || {}),
        plan: data.plan || currentProfile?.plan || "Free",
        generations_used:
            data.generationsUsed !== undefined
                ? Number(data.generationsUsed)
                : Number(
                      currentProfile?.generations_used
                  ) || 0
    };

    renderProfile();
}

async function refreshProfile() {
    if (!currentUser) {
        return null;
    }

    currentProfile = await getProfile(currentUser.id);
    renderProfile();
    return currentProfile;
}

function openAccountSidebar() {
    if (!currentUser) {
        return;
    }

    authElements.accountSidebar?.classList.add("open");
    authElements.accountSidebar?.setAttribute(
        "aria-hidden",
        "false"
    );

    if (authElements.accountOverlay) {
        authElements.accountOverlay.hidden = false;
    }

    document.body.classList.add("sidebar-open");
}

function closeAccountSidebar() {
    authElements.accountSidebar?.classList.remove("open");
    authElements.accountSidebar?.setAttribute(
        "aria-hidden",
        "true"
    );

    if (authElements.accountOverlay) {
        authElements.accountOverlay.hidden = true;
    }

    document.body.classList.remove("sidebar-open");
}

async function showLoggedInState(user) {
    currentUser = user;

    if (authElements.authBox) {
        authElements.authBox.hidden = true;
    }

    if (authElements.accountButton) {
        authElements.accountButton.hidden = false;
    }

    if (authElements.profileBox) {
        authElements.profileBox.hidden = false;
    }

    await refreshProfile();
}

function showLoggedOutState() {
    currentUser = null;
    currentProfile = null;

    if (authElements.authBox) {
        authElements.authBox.hidden = false;
    }

    if (authElements.accountButton) {
        authElements.accountButton.hidden = true;
    }

    if (authElements.profileBox) {
        authElements.profileBox.hidden = true;
    }

    closeAccountSidebar();
    updateGeneratorButtons();
}

function getAuthInputs() {
    return {
        username:
            authElements.usernameInput?.value.trim() || "",
        email:
            authElements.emailInput?.value.trim() || "",
        password:
            authElements.passwordInput?.value || ""
    };
}

async function signUp() {
    try {
        const { username, email, password } = getAuthInputs();

        if (!username || !email || password.length < 6) {
            throw new Error(
                "Enter a username, email, and password of at least 6 characters."
            );
        }

        const { data, error } =
            await supabaseClient.auth.signUp({
                email,
                password,
                options: {
                    data: { username }
                }
            });

        if (error) {
            throw error;
        }

        if (data.session?.user) {
            await showLoggedInState(data.session.user);
        } else {
            setMessage(
                authElements.authMessage,
                "Check your email to confirm your account.",
                "success"
            );
        }
    } catch (error) {
        setMessage(
            authElements.authMessage,
            error.message,
            "error"
        );
    }
}

async function signIn() {
    try {
        const { email, password } = getAuthInputs();

        const { data, error } =
            await supabaseClient.auth.signInWithPassword({
                email,
                password
            });

        if (error) {
            throw error;
        }

        await showLoggedInState(data.user);
    } catch (error) {
        setMessage(
            authElements.authMessage,
            error.message,
            "error"
        );
    }
}

async function logout() {
    await supabaseClient.auth.signOut();
    showLoggedOutState();
}

async function redeemProCode() {
    try {
        const code =
            authElements.proAccessCode?.value.trim() || "";

        if (!code) {
            throw new Error("Enter the access code.");
        }

        const token = await getAccessToken();

        const response = await fetch(
            `${API_URL}/redeem-access-code`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({ code })
            }
        );

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            throw new Error(
                data.error ||
                    `Server error ${response.status}.`
            );
        }

        setMessage(
            authElements.redeemMessage,
            "Pro access unlocked.",
            "success"
        );

        await refreshProfile();
    } catch (error) {
        setMessage(
            authElements.redeemMessage,
            error.message,
            "error"
        );
    }
}

supabaseClient.auth.onAuthStateChange((event, session) => {
    if (session?.user) {
        setTimeout(
            () => showLoggedInState(session.user),
            0
        );
    } else if (event === "SIGNED_OUT") {
        showLoggedOutState();
    }
});

authElements.signUpButton?.addEventListener("click", signUp);
authElements.signInButton?.addEventListener("click", signIn);
authElements.logoutButton?.addEventListener("click", logout);
authElements.accountButton?.addEventListener(
    "click",
    openAccountSidebar
);
authElements.closeSidebarButton?.addEventListener(
    "click",
    closeAccountSidebar
);
authElements.accountOverlay?.addEventListener(
    "click",
    closeAccountSidebar
);
authElements.redeemCodeButton?.addEventListener(
    "click",
    redeemProCode
);

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
        closeAccountSidebar();
    }
});

window.resumeAIAuth = {
    getAccessToken,
    refreshProfile,
    applyGenerationUsage,
    updateGeneratorButtons,
    isLoggedIn: () => Boolean(currentUser),
    getCurrentProfile: () => currentProfile
};

(async function initializeAuthentication() {
    const {
        data: { session }
    } = await supabaseClient.auth.getSession();

    if (session?.user) {
        await showLoggedInState(session.user);
    } else {
        showLoggedOutState();
    }
})();
