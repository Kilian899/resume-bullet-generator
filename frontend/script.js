const RESUME_AI_API_URL = "https://resumeai-backend-ch82.onrender.com";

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
    copyButton: document.getElementById("copy-button"),
    downloadButton: document.getElementById("download-button")
};

let lastResultType = "result";

function getGeneratorInputs() {
    const selectedOption =
        generatorElements.job?.options?.[
            generatorElements.job.selectedIndex
        ];

    return {
        job:
            selectedOption?.text?.trim() ||
            generatorElements.job?.value?.trim() ||
            "",
        experience:
            generatorElements.experience?.value?.trim() || "0",
        details:
            generatorElements.details?.value?.trim() || "",
        jobDescription:
            generatorElements.jobDescription?.value?.trim() || ""
    };
}

function validateGeneratorInputs({ job, details }) {
    if (!job) {
        throw new Error("Select a profession.");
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
        generatorElements.result.classList.toggle(
            "loading",
            isLoading
        );
    }
}

function setGenerationLoading(isLoading, activeButton) {
    const buttons = [
        generatorElements.generateBulletsButton,
        generatorElements.generateCoverLetterButton
    ];

    for (const button of buttons) {
        if (button) {
            button.disabled = isLoading;
        }
    }

    if (activeButton) {
        activeButton.dataset.originalText ||=
            activeButton.textContent;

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

    const response = await fetch(
        `${RESUME_AI_API_URL}${endpoint}`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`
            },
            body: JSON.stringify(payload)
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        if (data.code === "LIMIT_REACHED") {
            throw new Error(
                "You have used all 10 free generations."
            );
        }

        if (data.code === "PRO_REQUIRED") {
            throw new Error(
                "Cover letters require Pro access. Enter your code in My account."
            );
        }

        if (response.status === 401) {
            throw new Error("Your session expired. Sign in again.");
        }

        throw new Error(
            data.error || `Server error ${response.status}.`
        );
    }

    if (!data.result?.trim()) {
        throw new Error("The AI returned an empty result.");
    }

    return data;
}

async function runGeneration(options) {
    try {
        const payload = getGeneratorInputs();
        validateGeneratorInputs(payload);

        setGenerationLoading(true, options.button);
        showResult(
            options.title,
            options.loadingMessage,
            true
        );

        const data = await sendGenerationRequest(
            options.endpoint,
            payload
        );

        lastResultType = options.resultType;
        showResult(
            options.title,
            data.result.trim(),
            false
        );

        window.resumeAIAuth?.applyGenerationUsage(data);
        await window.resumeAIAuth?.refreshProfile();
    } catch (error) {
        console.error(error);
        showResult(
            "Generation error",
            `Error: ${error.message}`,
            false
        );
    } finally {
        setGenerationLoading(false, options.button);
    }
}

generatorElements.generateBulletsButton?.addEventListener(
    "click",
    () =>
        runGeneration({
            endpoint: "/generate",
            title: "Resume bullets",
            loadingMessage:
                "Generating your AI resume bullets...",
            resultType: "resume-bullets",
            button: generatorElements.generateBulletsButton
        })
);

generatorElements.generateCoverLetterButton?.addEventListener(
    "click",
    () =>
        runGeneration({
            endpoint: "/generate-cover-letter",
            title: "Cover letter",
            loadingMessage:
                "Generating your AI cover letter...",
            resultType: "cover-letter",
            button:
                generatorElements.generateCoverLetterButton
        })
);

function getCompletedResult() {
    const text =
        generatorElements.result?.textContent?.trim() || "";

    if (
        !text ||
        text.startsWith("Error:") ||
        generatorElements.result?.classList.contains("loading")
    ) {
        return "";
    }

    return text;
}

generatorElements.copyButton?.addEventListener(
    "click",
    async () => {
        const text = getCompletedResult();

        if (!text) {
            window.alert(
                "Generate a completed result before copying."
            );
            return;
        }

        await navigator.clipboard.writeText(text);
    }
);

generatorElements.downloadButton?.addEventListener(
    "click",
    () => {
        const text = getCompletedResult();

        if (!text) {
            window.alert(
                "Generate a completed result before downloading."
            );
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
    }
);
