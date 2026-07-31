require("dotenv").config();

const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { createClient } = require("@supabase/supabase-js");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const FREE_LIMIT = 10;

const {
    SUPABASE_URL,
    PRO_ACCESS_CODE,
    OPENROUTER_API_KEY
} = process.env;

const SUPABASE_PUBLISHABLE_KEY =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY;

const SUPABASE_SECRET_KEY =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY;

const OPENROUTER_MODEL =
    process.env.OPENROUTER_MODEL || "openrouter/free";

const APP_URL =
    process.env.APP_URL ||
    "https://resume-bullet-generator-a9pu.vercel.app";

function requireEnv(name, value) {
    if (!value) {
        throw new Error(`Missing environment variable: ${name}`);
    }
}

[
    ["SUPABASE_URL", SUPABASE_URL],
    ["SUPABASE_PUBLISHABLE_KEY", SUPABASE_PUBLISHABLE_KEY],
    ["SUPABASE_SECRET_KEY", SUPABASE_SECRET_KEY],
    ["PRO_ACCESS_CODE", PRO_ACCESS_CODE],
    ["OPENROUTER_API_KEY", OPENROUTER_API_KEY]
].forEach(([name, value]) => requireEnv(name, value));

const allowedOrigins = (
    process.env.ALLOWED_ORIGINS ||
    "http://127.0.0.1:5500,http://localhost:5500"
)
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean);

const supabaseAuth = createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    }
);

const supabaseAdmin = createClient(
    SUPABASE_URL,
    SUPABASE_SECRET_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    }
);

app.disable("x-powered-by");

app.use(
    cors({
        origin(origin, callback) {
            if (!origin || allowedOrigins.includes(origin)) {
                return callback(null, true);
            }

            return callback(
                new Error("Origin not allowed by CORS.")
            );
        }
    })
);

app.use(express.json({ limit: "20kb" }));

function clean(value, maxLength) {
    return String(value ?? "")
        .replace(/\u0000/g, "")
        .trim()
        .slice(0, maxLength);
}

function readFields(body = {}) {
    return {
        job: clean(body.job, 120),
        experience: clean(body.experience || "0", 20),
        details: clean(body.details, 4000),
        jobDescription: clean(body.jobDescription, 8000)
    };
}

function validateFields(fields) {
    if (!fields.job) {
        const error = new Error(
            "Please select a profession."
        );
        error.status = 400;
        throw error;
    }

    if (!fields.details) {
        const error = new Error(
            "Please describe your work experience."
        );
        error.status = 400;
        throw error;
    }
}

async function authenticate(request, response, next) {
    try {
        const authorization =
            request.get("authorization") || "";

        const [scheme, token] = authorization.split(" ");

        if (scheme !== "Bearer" || !token) {
            return response.status(401).json({
                error: "Sign in to continue."
            });
        }

        const {
            data: { user },
            error
        } = await supabaseAuth.auth.getUser(token);

        if (error || !user) {
            return response.status(401).json({
                error: "Your session is invalid or expired."
            });
        }

        request.user = user;
        next();
    } catch (error) {
        next(error);
    }
}

async function getProfile(userId) {
    const { data, error } = await supabaseAdmin
        .from("profiles")
        .select("username, plan, generations_used")
        .eq("id", userId)
        .single();

    if (error) {
        throw new Error(
            `Could not load profile: ${error.message}`
        );
    }

    return data;
}

async function consumeGeneration(userId) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const profile = await getProfile(userId);

        const plan = profile.plan || "Free";
        const used =
            Number(profile.generations_used) || 0;

        if (plan.toLowerCase() === "pro") {
            return {
                allowed: true,
                plan: "Pro",
                used,
                remaining: null,
                consumed: false
            };
        }

        if (used >= FREE_LIMIT) {
            return {
                allowed: false,
                plan: "Free",
                used,
                remaining: 0,
                consumed: false
            };
        }

        const nextUsed = used + 1;

        const { data, error } = await supabaseAdmin
            .from("profiles")
            .update({ generations_used: nextUsed })
            .eq("id", userId)
            .eq("generations_used", used)
            .select("plan, generations_used");

        if (error) {
            throw new Error(
                `Could not update generation count: ${error.message}`
            );
        }

        if (data?.length === 1) {
            return {
                allowed: true,
                plan: data[0].plan || "Free",
                used: Number(data[0].generations_used),
                remaining: Math.max(
                    FREE_LIMIT -
                        Number(data[0].generations_used),
                    0
                ),
                consumed: true
            };
        }
    }

    throw new Error(
        "The generation counter was busy. Try again."
    );
}

async function refundGeneration(userId) {
    try {
        const profile = await getProfile(userId);

        if (
            String(profile.plan).toLowerCase() === "pro"
        ) {
            return;
        }

        const used =
            Number(profile.generations_used) || 0;

        if (used <= 0) {
            return;
        }

        await supabaseAdmin
            .from("profiles")
            .update({ generations_used: used - 1 })
            .eq("id", userId)
            .eq("generations_used", used);
    } catch (error) {
        console.error(
            "Generation refund failed:",
            error.message
        );
    }
}

async function askAI(prompt) {
    const controller = new AbortController();

    const timeout = setTimeout(
        () => controller.abort(),
        120000
    );

    try {
        const response = await fetch(
            "https://openrouter.ai/api/v1/chat/completions",
            {
                method: "POST",
                headers: {
                    Authorization:
                        `Bearer ${OPENROUTER_API_KEY}`,
                    "Content-Type": "application/json",
                    "HTTP-Referer": APP_URL,
                    "X-OpenRouter-Title": "ResumeAI"
                },
                body: JSON.stringify({
                    model: OPENROUTER_MODEL,
                    messages: [
                        {
                            role: "user",
                            content: prompt
                        }
                    ],
                    temperature: 0.7
                }),
                signal: controller.signal
            }
        );

        const data = await response
            .json()
            .catch(() => ({}));

        if (!response.ok) {
            throw new Error(
                data?.error?.message ||
                    `OpenRouter request failed with status ${response.status}.`
            );
        }

        const result = clean(
            data?.choices?.[0]?.message?.content,
            20000
        );

        if (!result) {
            throw new Error(
                "The AI returned an empty response."
            );
        }

        return result;
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error(
                "The AI request timed out. Try again."
            );
        }

        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

function resumePrompt(fields) {
    return `
You are a professional resume writer and ATS optimization expert.

Write exactly four strong resume bullet points.

Profession:
${fields.job}

Years of experience:
${fields.experience}

Candidate experience:
${fields.details}

${
    fields.jobDescription
        ? `Target job description:\n${fields.jobDescription}`
        : ""
}

Requirements:
- Return exactly four bullet points.
- Start each bullet with a strong action verb.
- Use concise professional language.
- Tailor the bullets to the supplied job description.
- Do not invent employers, qualifications, numbers, awards, or achievements.
- Start each bullet with •.
- Return only the bullet points.
`.trim();
}

function coverLetterPrompt(fields) {
    return `
You are a professional cover-letter writer.

Write a polished cover letter for this profession:
${fields.job}

Years of experience:
${fields.experience}

Candidate experience:
${fields.details}

${
    fields.jobDescription
        ? `Target job description:\n${fields.jobDescription}`
        : ""
}

Requirements:
- Write approximately 250 to 350 words.
- Begin with "Dear Hiring Manager,".
- Use a confident, natural, professional tone.
- Do not invent employers, qualifications, numbers, awards, or achievements.
- Do not include placeholders.
- End with "Sincerely,".
- Do not add a name after "Sincerely,".
- Return only the completed cover letter.
`.trim();
}

function codesMatch(submitted, correct) {
    const submittedHash = crypto
        .createHash("sha256")
        .update(submitted)
        .digest();

    const correctHash = crypto
        .createHash("sha256")
        .update(correct)
        .digest();

    return crypto.timingSafeEqual(
        submittedHash,
        correctHash
    );
}

app.get("/", (request, response) => {
    response.json({
        ok: true,
        message: "ResumeAI backend is running.",
        model: OPENROUTER_MODEL
    });
});

app.post(
    "/generate",
    authenticate,
    async (request, response, next) => {
        let consumed = false;

        try {
            const fields = readFields(request.body);
            validateFields(fields);

            const allowance = await consumeGeneration(
                request.user.id
            );

            if (!allowance.allowed) {
                return response.status(403).json({
                    code: "LIMIT_REACHED",
                    error:
                        "You have used all 10 free generations. Enter a Pro access code to continue.",
                    plan: allowance.plan,
                    generationsUsed: allowance.used,
                    generationsRemaining: 0
                });
            }

            consumed = allowance.consumed;

            const result = await askAI(
                resumePrompt(fields)
            );

            response.json({
                result,
                plan: allowance.plan,
                generationsUsed: allowance.used,
                generationsRemaining:
                    allowance.remaining
            });
        } catch (error) {
            if (consumed) {
                await refundGeneration(request.user.id);
            }

            next(error);
        }
    }
);

app.post(
    "/generate-cover-letter",
    authenticate,
    async (request, response, next) => {
        try {
            const profile = await getProfile(
                request.user.id
            );

            if (
                String(profile.plan).toLowerCase() !==
                "pro"
            ) {
                return response.status(403).json({
                    code: "PRO_REQUIRED",
                    error:
                        "Cover-letter generation requires Pro access."
                });
            }

            const fields = readFields(request.body);
            validateFields(fields);

            const result = await askAI(
                coverLetterPrompt(fields)
            );

            response.json({
                result,
                plan: "Pro",
                generationsUsed:
                    Number(profile.generations_used) || 0,
                generationsRemaining: null
            });
        } catch (error) {
            next(error);
        }
    }
);

app.post(
    "/redeem-access-code",
    authenticate,
    async (request, response, next) => {
        try {
            const submittedCode = clean(
                request.body?.code,
                200
            );

            if (!submittedCode) {
                return response.status(400).json({
                    error: "Enter an access code."
                });
            }

            if (
                !codesMatch(
                    submittedCode,
                    PRO_ACCESS_CODE
                )
            ) {
                return response.status(403).json({
                    error: "That access code is not valid."
                });
            }

            const { data, error } = await supabaseAdmin
                .from("profiles")
                .update({ plan: "Pro" })
                .eq("id", request.user.id)
                .select(
                    "username, plan, generations_used"
                )
                .single();

            if (error) {
                throw new Error(
                    `Could not unlock Pro: ${error.message}`
                );
            }

            response.json({
                message: "Pro access unlocked.",
                profile: data
            });
        } catch (error) {
            next(error);
        }
    }
);

app.use((error, request, response, next) => {
    console.error(error);

    if (response.headersSent) {
        return next(error);
    }

    const status = Number(error.status) || 500;

    response.status(status).json({
        error:
            error.message ||
            "The request failed. Check the Render logs."
    });
});

app.listen(PORT, () => {
    console.log(
        `ResumeAI server running on port ${PORT}`
    );
    console.log(
        `OpenRouter model: ${OPENROUTER_MODEL}`
    );
});