const GENERATOR_CONFIG = window.RESUME_AI_CONFIG;
const RESUME_AI_API_URL = String(GENERATOR_CONFIG.API_URL || "").replace(
    /\/$/,
    ""
);

const generatorElements = {
    job: document.getElementById("job"),
    experience: document.getElementById("experience"),
    details: document.getElementById("details"),
    jobDescription: document.getElementById("job-description"),
    generateBulletsButton: document.getElementById(
        "generate-bullets-button"
    ),
    generateCoverLetterButton: document.getElementById(
        "generate-cover-letter-button"
    ),
    resultCard: document.getElementById("result-card"),
    resultTitle: document.getElementById("result-title"),
    result: document.getElementById("result"),
    regenerateButton: document.getElementById("regenerate-button"),
    copyButton: document.getElementById("copy-button"),
    downloadButton: document.getElementById("download-button")
};

let lastResultType = "result";
let lastGenerationOptions = null;

function getGeneratorInputs() {
    return {
        job: generatorElements.job?.value?.trim() || "",
        experience: generatorElements.experience?.value?.trim() || "0",
        details: generatorElements.details?.value?.trim() || "",
        jobDescription:
            generatorElements.jobDescription?.value?.trim() || ""
    };
}

function validateGeneratorInputs({ job, details }) {
    if (!job) {
        throw new Error("Enter a profession or target role.");
    }

    if (!details) {
        throw new Error("Describe your work experience first.");
    }
}

function showResult(title, message, isLoading = false) {
    if (generatorElements.resultCard) {
        generatorElements.resultCard.hidden = false;
    }

    if (generatorElements.resultTitle) {
        generatorElements.resultTitle.textContent = title;
    }

    if (generatorElements.result) {
        generatorElements.result.textContent = message;
        generatorElements.result.classList.toggle("loading", isLoading);
    }

    if (generatorElements.regenerateButton) {
        generatorElements.regenerateButton.hidden = isLoading || !lastGenerationOptions;
    }
}

function setGenerationLoading(isLoading, activeButton) {
    const buttons = [
        generatorElements.generateBulletsButton,
        generatorElements.generateCoverLetterButton,
        generatorElements.regenerateButton
    ];

    for (const button of buttons) {
        if (button) {
            button.disabled = isLoading;
        }
    }

    if (activeButton) {
        activeButton.dataset.originalText ||= activeButton.textContent;
        activeButton.textContent = isLoading
            ? "Generating..."
            : activeButton.dataset.originalText;
    }

    if (!isLoading) {
        window.resumeAIAuth?.updateGeneratorButtons();
    }
}

async function sendGenerationRequest(endpoint, payload) {
    const token = await window.resumeAIAuth?.getAccessToken();

    if (!token) {
        throw new Error("Sign in before using the generator.");
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 130000);

    try {
        let response;

        try {
            response = await fetch(`${RESUME_AI_API_URL}${endpoint}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify(payload),
                signal: controller.signal
            });
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("The AI request timed out. Try again.");
            }

            throw new Error(
                "The app could not reach the ResumeAI server. Check the backend deployment and internet connection."
            );
        }

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            if (data.code === "LIMIT_REACHED") {
                const resetText = data.resetAt
                    ? ` Your allowance resets ${new Intl.DateTimeFormat(
                          undefined,
                          { dateStyle: "medium" }
                      ).format(new Date(data.resetAt))}.`
                    : "";

                throw new Error(
                    `You have used all 10 free generations.${resetText}`
                );
            }

            if (data.code === "PRO_REQUIRED") {
                throw new Error(
                    "Cover letters require Pro access. Enter your code in My account."
                );
            }

            if (data.code === "EMAIL_NOT_VERIFIED") {
                throw new Error(
                    "Confirm your email before using the AI generator."
                );
            }

            if (response.status === 401) {
                throw new Error("Your session expired. Sign in again.");
            }

            if (response.status === 429) {
                throw new Error(
                    "Too many requests. Wait a moment and try again."
                );
            }

            throw new Error(data.error || `Server error ${response.status}.`);
        }

        if (!data.result?.trim()) {
            throw new Error("The AI returned an empty result.");
        }

        return data;
    } finally {
        window.clearTimeout(timeout);
    }
}

async function runGeneration(options) {
    try {
        const payload = getGeneratorInputs();
        validateGeneratorInputs(payload);

        lastGenerationOptions = options;
        setGenerationLoading(true, options.button);
        showResult(options.title, options.loadingMessage, true);

        const data = await sendGenerationRequest(options.endpoint, payload);

        lastResultType = options.resultType;
        showResult(options.title, data.result.trim(), false);

        window.resumeAIAuth?.applyGenerationUsage(data);
        await window.resumeAIAuth?.refreshProfile({ force: true });
    } catch (error) {
        console.error(error);
        showResult("Generation error", `Error: ${error.message}`, false);
    } finally {
        setGenerationLoading(false, options.button);
    }
}

const bulletOptions = {
    endpoint: "/generate",
    title: "Resume bullets",
    loadingMessage: "Generating your AI resume bullets...",
    resultType: "resume-bullets",
    button: generatorElements.generateBulletsButton
};

const coverLetterOptions = {
    endpoint: "/generate-cover-letter",
    title: "Cover letter",
    loadingMessage: "Generating your AI cover letter...",
    resultType: "cover-letter",
    button: generatorElements.generateCoverLetterButton
};

generatorElements.generateBulletsButton?.addEventListener("click", () =>
    runGeneration(bulletOptions)
);

generatorElements.generateCoverLetterButton?.addEventListener("click", () =>
    runGeneration(coverLetterOptions)
);

generatorElements.regenerateButton?.addEventListener("click", () => {
    if (lastGenerationOptions) {
        runGeneration({
            ...lastGenerationOptions,
            button: generatorElements.regenerateButton
        });
    }
});

function getCompletedResult() {
    const text = generatorElements.result?.textContent?.trim() || "";

    if (
        !text ||
        text.startsWith("Error:") ||
        generatorElements.result?.classList.contains("loading")
    ) {
        return "";
    }

    return text;
}

async function copyResult() {
    const text = getCompletedResult();

    if (!text) {
        window.alert("Generate a completed result before copying.");
        return;
    }

    try {
        await navigator.clipboard.writeText(text);
        const originalText = generatorElements.copyButton.textContent;
        generatorElements.copyButton.textContent = "Copied";
        window.setTimeout(() => {
            generatorElements.copyButton.textContent = originalText;
        }, 1200);
    } catch (error) {
        const textArea = document.createElement("textarea");
        textArea.value = text;
        textArea.style.position = "fixed";
        textArea.style.opacity = "0";
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand("copy");
        textArea.remove();
    }
}

generatorElements.copyButton?.addEventListener("click", copyResult);

generatorElements.downloadButton?.addEventListener("click", () => {
    const text = getCompletedResult();

    if (!text) {
        window.alert("Generate a completed result before downloading.");
        return;
    }

    const blob = new Blob([text], {
        type: "text/plain;charset=utf-8"
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `ResumeAI-${lastResultType}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
});
