const FREE_GENERATION_LIMIT = 10;
const CONFIG = window.RESUME_AI_CONFIG;
const API_URL = String(CONFIG.API_URL || "").replace(/\/$/, "");
const APP_URL = String(CONFIG.APP_URL || window.location.origin).replace(/\/$/, "");
const AUTH_REDIRECT_URL = ["localhost", "127.0.0.1"].includes(
    window.location.hostname
)
    ? window.location.origin
    : APP_URL;

const authElements = {
    authBox: document.getElementById("auth-box"),
    usernameInput: document.getElementById("auth-username"),
    emailInput: document.getElementById("auth-email"),
    passwordInput: document.getElementById("auth-password"),
    signUpButton: document.getElementById("signup-button"),
    signInButton: document.getElementById("signin-button"),
    forgotPasswordButton: document.getElementById("forgot-password-button"),
    resendVerificationLoginButton: document.getElementById(
        "resend-verification-login-button"
    ),
    authMessage: document.getElementById("auth-message"),

    recoveryCard: document.getElementById("password-recovery-card"),
    recoveryPassword: document.getElementById("recovery-password"),
    recoveryPasswordConfirm: document.getElementById(
        "recovery-password-confirm"
    ),
    completeRecoveryButton: document.getElementById(
        "complete-password-recovery-button"
    ),
    recoveryMessage: document.getElementById("recovery-message"),

    accountButton: document.getElementById("account-button"),
    accountSidebar: document.getElementById("account-sidebar"),
    accountOverlay: document.getElementById("account-overlay"),
    closeSidebarButton: document.getElementById("close-sidebar-button"),
    logoutButton: document.getElementById("logout-button"),
    profileBox: document.getElementById("profile-box"),
    profileUsername: document.getElementById("profile-username"),
    profileEmail: document.getElementById("profile-email"),
    profilePlan: document.getElementById("profile-plan"),
    profileVerification: document.getElementById("profile-verification"),
    profileGenerations: document.getElementById("profile-generations"),
    profileResetDate: document.getElementById("profile-reset-date"),

    upgradeBox: document.getElementById("upgrade-box"),
    proAccessCode: document.getElementById("pro-access-code"),
    redeemCodeButton: document.getElementById("redeem-code-button"),
    redeemMessage: document.getElementById("redeem-message"),

    settingsUsername: document.getElementById("settings-username"),
    updateUsernameButton: document.getElementById("update-username-button"),
    usernameMessage: document.getElementById("username-message"),

    settingsEmail: document.getElementById("settings-email"),
    updateEmailButton: document.getElementById("update-email-button"),
    resendVerificationButton: document.getElementById(
        "resend-verification-button"
    ),
    emailMessage: document.getElementById("email-message"),

    settingsPassword: document.getElementById("settings-password"),
    settingsPasswordConfirm: document.getElementById(
        "settings-password-confirm"
    ),
    updatePasswordButton: document.getElementById("update-password-button"),
    passwordMessage: document.getElementById("password-message"),

    deletePassword: document.getElementById("delete-password"),
    deleteConfirmation: document.getElementById("delete-confirmation"),
    deleteAccountButton: document.getElementById("delete-account-button"),
    deleteMessage: document.getElementById("delete-message"),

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
let recoveryMode = false;
let profileRequest = null;

function setMessage(element, message = "", type = "") {
    if (!element) {
        return;
    }

    const isCompact = element.classList.contains("compact-message");

    element.textContent = message;
    element.className = "status-message";

    if (isCompact) {
        element.classList.add("compact-message");
    }

    if (type) {
        element.classList.add(type);
    }
}

function setButtonLoading(button, isLoading, loadingText = "Working...") {
    if (!button) {
        return;
    }

    button.dataset.originalText ||= button.textContent;
    button.disabled = isLoading;
    button.textContent = isLoading
        ? loadingText
        : button.dataset.originalText;
}

function mapAuthError(error) {
    const message = String(error?.message || "Authentication failed.");
    const normalized = message.toLowerCase();

    if (normalized.includes("invalid login credentials")) {
        return "The email or password is incorrect.";
    }

    if (normalized.includes("email not confirmed")) {
        return "Confirm your email before signing in.";
    }

    if (normalized.includes("user already registered")) {
        return "An account already exists for that email.";
    }

    if (normalized.includes("password")) {
        return message;
    }

    if (normalized.includes("rate limit") || normalized.includes("too many")) {
        return "Too many attempts. Wait a moment and try again.";
    }

    return message;
}

function formatDate(value) {
    if (!value) {
        return "—";
    }

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return "—";
    }

    return new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium"
    }).format(date);
}

function isPro() {
    return String(currentProfile?.plan || "").toLowerCase() === "pro";
}

function isEmailVerified() {
    return Boolean(
        currentProfile?.emailVerified ?? currentUser?.email_confirmed_at
    );
}

function remainingGenerations() {
    if (isPro()) {
        return null;
    }

    if (currentProfile?.generationsRemaining !== undefined) {
        return Math.max(Number(currentProfile.generationsRemaining) || 0, 0);
    }

    const used = Number(currentProfile?.generationsUsed) || 0;
    return Math.max(FREE_GENERATION_LIMIT - used, 0);
}

function updateGeneratorButtons() {
    const loggedIn = Boolean(currentUser);
    const verified = isEmailVerified();
    const remaining = remainingGenerations();
    const limitReached = loggedIn && !isPro() && remaining === 0;

    if (authElements.generateBulletsButton) {
        authElements.generateBulletsButton.disabled =
            !loggedIn || !verified || limitReached;
    }

    if (authElements.generateCoverLetterButton) {
        authElements.generateCoverLetterButton.disabled =
            !loggedIn || !verified || !isPro();
    }

    if (!authElements.generatorAccessMessage) {
        return;
    }

    if (!loggedIn) {
        authElements.generatorAccessMessage.textContent =
            "Sign in to use the AI generator.";
    } else if (!verified) {
        authElements.generatorAccessMessage.textContent =
            "Confirm your email before using the AI generator.";
    } else if (isPro()) {
        authElements.generatorAccessMessage.textContent =
            "Pro access active. Resume bullets and cover letters are unlimited.";
    } else if (limitReached) {
        authElements.generatorAccessMessage.textContent =
            `You have used all 10 free generations. Your allowance resets ${formatDate(
                currentProfile?.generationWindowEndsAt
            )}.`;
    } else {
        authElements.generatorAccessMessage.textContent =
            `${remaining} of ${FREE_GENERATION_LIMIT} free resume-bullet generations remain. Cover letters require Pro.`;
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

async function apiRequest(path, options = {}) {
    const token = await getAccessToken();

    if (!token) {
        throw new Error("Your session expired. Sign in again.");
    }

    let response;

    try {
        response = await fetch(`${API_URL}${path}`, {
            ...options,
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
                ...(options.headers || {})
            }
        });
    } catch (error) {
        throw new Error(
            "The app could not reach the ResumeAI server. Check the backend deployment and internet connection."
        );
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        if (data.code === "EMAIL_NOT_VERIFIED") {
            throw new Error("Confirm your email before continuing.");
        }

        if (response.status === 401) {
            throw new Error("Your session expired. Sign in again.");
        }

        throw new Error(data.error || `Server error ${response.status}.`);
    }

    return data;
}

function renderProfile() {
    if (!currentUser || !currentProfile) {
        updateGeneratorButtons();
        return;
    }

    const username =
        currentProfile.username ||
        currentUser.user_metadata?.username ||
        currentUser.email?.split("@")[0] ||
        "User";

    if (authElements.profileUsername) {
        authElements.profileUsername.textContent = username;
    }

    if (authElements.profileEmail) {
        authElements.profileEmail.textContent =
            currentProfile.email || currentUser.email || "No email";
    }

    if (authElements.profilePlan) {
        authElements.profilePlan.textContent = isPro() ? "Pro" : "Free";
        authElements.profilePlan.classList.toggle("pro", isPro());
    }

    if (authElements.profileVerification) {
        const verified = isEmailVerified();
        authElements.profileVerification.textContent = verified
            ? "Email verified"
            : "Email unverified";
        authElements.profileVerification.classList.toggle("verified", verified);
    }

    if (authElements.profileGenerations) {
        authElements.profileGenerations.textContent = isPro()
            ? "Unlimited"
            : `${remainingGenerations()} of ${FREE_GENERATION_LIMIT} remaining`;
    }

    if (authElements.profileResetDate) {
        authElements.profileResetDate.textContent = isPro()
            ? "Not applicable"
            : formatDate(currentProfile.generationWindowEndsAt);
    }

    if (authElements.upgradeBox) {
        authElements.upgradeBox.hidden = isPro();
    }

    if (authElements.settingsUsername && !authElements.settingsUsername.matches(":focus")) {
        authElements.settingsUsername.value = username;
    }

    if (authElements.settingsEmail && !authElements.settingsEmail.matches(":focus")) {
        authElements.settingsEmail.value =
            currentProfile.email || currentUser.email || "";
    }

    updateGeneratorButtons();
}

function normalizeProfile(profile = {}) {
    return {
        username: profile.username || "User",
        plan: profile.plan || "Free",
        generationsUsed: Number(profile.generationsUsed) || 0,
        generationsRemaining:
            profile.generationsRemaining === null
                ? null
                : Number(profile.generationsRemaining) || 0,
        generationWindowStartedAt: profile.generationWindowStartedAt || null,
        generationWindowEndsAt: profile.generationWindowEndsAt || null,
        createdAt: profile.createdAt || null,
        email: profile.email || currentUser?.email || null,
        emailVerified: Boolean(profile.emailVerified)
    };
}

function applyGenerationUsage(data) {
    if (!currentUser || !data) {
        return;
    }

    currentProfile = normalizeProfile({
        ...(currentProfile || {}),
        plan: data.plan || currentProfile?.plan,
        generationsUsed:
            data.generationsUsed ?? currentProfile?.generationsUsed,
        generationsRemaining:
            data.generationsRemaining ?? currentProfile?.generationsRemaining,
        generationWindowEndsAt:
            data.generationWindowEndsAt ||
            data.resetAt ||
            currentProfile?.generationWindowEndsAt
    });

    renderProfile();
}

async function refreshProfile({ force = false } = {}) {
    if (!currentUser) {
        return null;
    }

    if (profileRequest && !force) {
        return profileRequest;
    }

    profileRequest = apiRequest("/profile")
        .then(data => {
            currentProfile = normalizeProfile(data.profile || data);
            renderProfile();
            return currentProfile;
        })
        .finally(() => {
            profileRequest = null;
        });

    return profileRequest;
}

function openAccountSidebar() {
    if (!currentUser) {
        return;
    }

    authElements.accountSidebar?.classList.add("open");
    authElements.accountSidebar?.setAttribute("aria-hidden", "false");

    if (authElements.accountOverlay) {
        authElements.accountOverlay.hidden = false;
    }

    document.body.classList.add("sidebar-open");
    refreshProfile({ force: true }).catch(console.error);
}

function closeAccountSidebar() {
    authElements.accountSidebar?.classList.remove("open");
    authElements.accountSidebar?.setAttribute("aria-hidden", "true");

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

    try {
        await refreshProfile({ force: true });
    } catch (error) {
        console.error(error);
        setMessage(authElements.authMessage, error.message, "error");
        updateGeneratorButtons();
    }
}

function showLoggedOutState() {
    currentUser = null;
    currentProfile = null;

    if (authElements.authBox) {
        authElements.authBox.hidden = recoveryMode;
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
        username: authElements.usernameInput?.value.trim() || "",
        email: authElements.emailInput?.value.trim() || "",
        password: authElements.passwordInput?.value || ""
    };
}

async function signUp() {
    setMessage(authElements.authMessage);
    setButtonLoading(authElements.signUpButton, true, "Creating account...");

    try {
        const { username, email, password } = getAuthInputs();

        if (username.length < 2 || username.length > 40) {
            throw new Error("Username must contain 2 to 40 characters.");
        }

        if (!email) {
            throw new Error("Enter your email address.");
        }

        if (password.length < 8) {
            throw new Error("Password must contain at least 8 characters.");
        }

        const { data, error } = await supabaseClient.auth.signUp({
            email,
            password,
            options: {
                data: { username },
                emailRedirectTo: AUTH_REDIRECT_URL
            }
        });

        if (error) {
            throw error;
        }

        authElements.passwordInput.value = "";

        if (data.session?.user) {
            await showLoggedInState(data.session.user);
            setMessage(
                authElements.authMessage,
                "Account created. Email confirmation is currently disabled in Supabase.",
                "warning"
            );
        } else {
            setMessage(
                authElements.authMessage,
                "Account created. Check your inbox and confirm your email before signing in.",
                "success"
            );
        }
    } catch (error) {
        setMessage(authElements.authMessage, mapAuthError(error), "error");
    } finally {
        setButtonLoading(authElements.signUpButton, false);
    }
}

async function signIn() {
    setMessage(authElements.authMessage);
    setButtonLoading(authElements.signInButton, true, "Signing in...");

    try {
        const { email, password } = getAuthInputs();

        if (!email || !password) {
            throw new Error("Enter your email and password.");
        }

        const { data, error } = await supabaseClient.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            throw error;
        }

        authElements.passwordInput.value = "";
        await showLoggedInState(data.user);
    } catch (error) {
        setMessage(authElements.authMessage, mapAuthError(error), "error");
    } finally {
        setButtonLoading(authElements.signInButton, false);
    }
}

async function requestPasswordReset() {
    setMessage(authElements.authMessage);
    setButtonLoading(
        authElements.forgotPasswordButton,
        true,
        "Sending reset email..."
    );

    try {
        const email = authElements.emailInput?.value.trim() || "";

        if (!email) {
            throw new Error("Enter your email address first.");
        }

        const { error } = await supabaseClient.auth.resetPasswordForEmail(
            email,
            {
                redirectTo: `${AUTH_REDIRECT_URL}/?mode=recovery`
            }
        );

        if (error) {
            throw error;
        }

        setMessage(
            authElements.authMessage,
            "Password reset email sent. Open the link in that email on this device.",
            "success"
        );
    } catch (error) {
        setMessage(authElements.authMessage, mapAuthError(error), "error");
    } finally {
        setButtonLoading(authElements.forgotPasswordButton, false);
    }
}

async function resendVerification(email, messageElement, button) {
    setMessage(messageElement);
    setButtonLoading(button, true, "Sending...");

    try {
        const normalizedEmail = String(email || "").trim();

        if (!normalizedEmail) {
            throw new Error("Enter an email address first.");
        }

        const { error } = await supabaseClient.auth.resend({
            type: "signup",
            email: normalizedEmail,
            options: {
                emailRedirectTo: AUTH_REDIRECT_URL
            }
        });

        if (error) {
            throw error;
        }

        setMessage(
            messageElement,
            "Verification email sent. Check your inbox and spam folder.",
            "success"
        );
    } catch (error) {
        setMessage(messageElement, mapAuthError(error), "error");
    } finally {
        setButtonLoading(button, false);
    }
}

function showRecoveryMode() {
    recoveryMode = true;

    if (authElements.recoveryCard) {
        authElements.recoveryCard.hidden = false;
        authElements.recoveryCard.scrollIntoView({
            behavior: "smooth",
            block: "center"
        });
    }

    if (authElements.authBox) {
        authElements.authBox.hidden = true;
    }
}

async function completePasswordRecovery() {
    setMessage(authElements.recoveryMessage);
    setButtonLoading(
        authElements.completeRecoveryButton,
        true,
        "Updating password..."
    );

    try {
        const password = authElements.recoveryPassword?.value || "";
        const confirmation =
            authElements.recoveryPasswordConfirm?.value || "";

        if (password.length < 8) {
            throw new Error("Password must contain at least 8 characters.");
        }

        if (password !== confirmation) {
            throw new Error("The passwords do not match.");
        }

        const { error } = await supabaseClient.auth.updateUser({ password });

        if (error) {
            throw error;
        }

        authElements.recoveryPassword.value = "";
        authElements.recoveryPasswordConfirm.value = "";
        recoveryMode = false;

        setMessage(
            authElements.recoveryMessage,
            "Password updated successfully. You are signed in.",
            "success"
        );

        window.history.replaceState({}, document.title, window.location.pathname);

        window.setTimeout(() => {
            if (authElements.recoveryCard) {
                authElements.recoveryCard.hidden = true;
            }
        }, 1800);
    } catch (error) {
        setMessage(authElements.recoveryMessage, mapAuthError(error), "error");
    } finally {
        setButtonLoading(authElements.completeRecoveryButton, false);
    }
}

async function logout() {
    setButtonLoading(authElements.logoutButton, true, "Logging out...");

    try {
        await supabaseClient.auth.signOut();
        showLoggedOutState();
    } finally {
        setButtonLoading(authElements.logoutButton, false);
    }
}

async function redeemProCode() {
    setMessage(authElements.redeemMessage);
    setButtonLoading(authElements.redeemCodeButton, true, "Checking code...");

    try {
        const code = authElements.proAccessCode?.value.trim() || "";

        if (!code) {
            throw new Error("Enter the access code.");
        }

        const data = await apiRequest("/redeem-access-code", {
            method: "POST",
            body: JSON.stringify({ code })
        });

        authElements.proAccessCode.value = "";
        currentProfile = normalizeProfile(data.profile || currentProfile);
        renderProfile();

        setMessage(
            authElements.redeemMessage,
            data.message || "Pro access unlocked.",
            "success"
        );
    } catch (error) {
        setMessage(authElements.redeemMessage, error.message, "error");
    } finally {
        setButtonLoading(authElements.redeemCodeButton, false);
    }
}

async function updateUsername() {
    setMessage(authElements.usernameMessage);
    setButtonLoading(
        authElements.updateUsernameButton,
        true,
        "Saving username..."
    );

    try {
        const username = authElements.settingsUsername?.value.trim() || "";

        if (username.length < 2 || username.length > 40) {
            throw new Error("Username must contain 2 to 40 characters.");
        }

        const data = await apiRequest("/account/username", {
            method: "PATCH",
            body: JSON.stringify({ username })
        });

        currentProfile = normalizeProfile(data.profile || currentProfile);
        currentUser = {
            ...currentUser,
            user_metadata: {
                ...(currentUser?.user_metadata || {}),
                username
            }
        };
        renderProfile();

        setMessage(
            authElements.usernameMessage,
            "Username updated.",
            "success"
        );
    } catch (error) {
        setMessage(authElements.usernameMessage, error.message, "error");
    } finally {
        setButtonLoading(authElements.updateUsernameButton, false);
    }
}

async function updateEmail() {
    setMessage(authElements.emailMessage);
    setButtonLoading(authElements.updateEmailButton, true, "Updating email...");

    try {
        const email = authElements.settingsEmail?.value.trim() || "";

        if (!email) {
            throw new Error("Enter the new email address.");
        }

        if (email.toLowerCase() === String(currentUser?.email || "").toLowerCase()) {
            throw new Error("That is already your current email address.");
        }

        const { error } = await supabaseClient.auth.updateUser({ email });

        if (error) {
            throw error;
        }

        setMessage(
            authElements.emailMessage,
            "Email change requested. Follow the confirmation links Supabase sends before the address changes.",
            "success"
        );
    } catch (error) {
        setMessage(authElements.emailMessage, mapAuthError(error), "error");
    } finally {
        setButtonLoading(authElements.updateEmailButton, false);
    }
}

async function updatePassword() {
    setMessage(authElements.passwordMessage);
    setButtonLoading(
        authElements.updatePasswordButton,
        true,
        "Updating password..."
    );

    try {
        const password = authElements.settingsPassword?.value || "";
        const confirmation =
            authElements.settingsPasswordConfirm?.value || "";

        if (password.length < 8) {
            throw new Error("Password must contain at least 8 characters.");
        }

        if (password !== confirmation) {
            throw new Error("The passwords do not match.");
        }

        const { error } = await supabaseClient.auth.updateUser({ password });

        if (error) {
            throw error;
        }

        authElements.settingsPassword.value = "";
        authElements.settingsPasswordConfirm.value = "";

        setMessage(
            authElements.passwordMessage,
            "Password updated.",
            "success"
        );
    } catch (error) {
        setMessage(authElements.passwordMessage, mapAuthError(error), "error");
    } finally {
        setButtonLoading(authElements.updatePasswordButton, false);
    }
}

async function deleteAccount() {
    setMessage(authElements.deleteMessage);

    const confirmed = window.confirm(
        "Permanently delete your ResumeAI account and profile? This cannot be undone."
    );

    if (!confirmed) {
        return;
    }

    setButtonLoading(
        authElements.deleteAccountButton,
        true,
        "Deleting account..."
    );

    try {
        const password = authElements.deletePassword?.value || "";
        const confirmation =
            authElements.deleteConfirmation?.value.trim() || "";
        const email = currentUser?.email || "";

        if (!password) {
            throw new Error("Enter your current password.");
        }

        if (confirmation !== "DELETE") {
            throw new Error("Type DELETE exactly to confirm account deletion.");
        }

        const { error: reauthError } =
            await supabaseClient.auth.signInWithPassword({
                email,
                password
            });

        if (reauthError) {
            throw new Error("Current password is incorrect.");
        }

        await apiRequest("/account/delete", {
            method: "POST",
            body: JSON.stringify({ confirmation: "DELETE" })
        });

        await supabaseClient.auth.signOut({ scope: "local" }).catch(() => {});
        showLoggedOutState();

        if (authElements.authBox) {
            authElements.authBox.hidden = false;
        }

        setMessage(
            authElements.authMessage,
            "Your account and profile were permanently deleted.",
            "success"
        );
    } catch (error) {
        setMessage(authElements.deleteMessage, error.message, "error");
    } finally {
        setButtonLoading(authElements.deleteAccountButton, false);
    }
}

supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
        showRecoveryMode();
    }

    if (session?.user) {
        window.setTimeout(() => {
            showLoggedInState(session.user).catch(console.error);
        }, 0);
    } else if (event === "SIGNED_OUT") {
        showLoggedOutState();
    }
});

authElements.signUpButton?.addEventListener("click", signUp);
authElements.signInButton?.addEventListener("click", signIn);
authElements.forgotPasswordButton?.addEventListener(
    "click",
    requestPasswordReset
);
authElements.resendVerificationLoginButton?.addEventListener(
    "click",
    () =>
        resendVerification(
            authElements.emailInput?.value,
            authElements.authMessage,
            authElements.resendVerificationLoginButton
        )
);
authElements.completeRecoveryButton?.addEventListener(
    "click",
    completePasswordRecovery
);
authElements.logoutButton?.addEventListener("click", logout);
authElements.accountButton?.addEventListener("click", openAccountSidebar);
authElements.closeSidebarButton?.addEventListener(
    "click",
    closeAccountSidebar
);
authElements.accountOverlay?.addEventListener("click", closeAccountSidebar);
authElements.redeemCodeButton?.addEventListener("click", redeemProCode);
authElements.updateUsernameButton?.addEventListener("click", updateUsername);
authElements.updateEmailButton?.addEventListener("click", updateEmail);
authElements.resendVerificationButton?.addEventListener(
    "click",
    () =>
        resendVerification(
            currentUser?.email,
            authElements.emailMessage,
            authElements.resendVerificationButton
        )
);
authElements.updatePasswordButton?.addEventListener("click", updatePassword);
authElements.deleteAccountButton?.addEventListener("click", deleteAccount);

document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
        closeAccountSidebar();
    }

    if (
        event.key === "Enter" &&
        document.activeElement === authElements.passwordInput
    ) {
        signIn();
    }
});

window.resumeAIAuth = {
    getAccessToken,
    refreshProfile,
    applyGenerationUsage,
    updateGeneratorButtons,
    isLoggedIn: () => Boolean(currentUser),
    isEmailVerified,
    getCurrentProfile: () => currentProfile
};

(async function initializeAuthentication() {
    const query = new URLSearchParams(window.location.search);

    if (query.get("mode") === "recovery") {
        recoveryMode = true;
    }

    const {
        data: { session },
        error
    } = await supabaseClient.auth.getSession();

    if (error) {
        setMessage(authElements.authMessage, mapAuthError(error), "error");
    }

    if (recoveryMode && session?.user) {
        showRecoveryMode();
    }

    if (session?.user) {
        await showLoggedInState(session.user);
    } else {
        showLoggedOutState();
    }
})();
