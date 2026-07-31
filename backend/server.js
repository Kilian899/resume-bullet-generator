require("dotenv").config();

const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { createClient } = require("@supabase/supabase-js");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const OLLAMA_URL =
    process.env.OLLAMA_URL ||
    "http://127.0.0.1:11434/api/generate";
const OLLAMA_MODEL =
    process.env.OLLAMA_MODEL || "llama3.1:8b";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY;
const SUPABASE_SECRET_KEY =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY;
const PRO_ACCESS_CODE = process.env.PRO_ACCESS_CODE;

function requireValue(name, value) {
    if (!value) {
        throw new Error(`Missing ${name} in backend/.env`);
    }
}

requireValue("SUPABASE_URL", SUPABASE_URL);
requireValue(
    "SUPABASE_PUBLISHABLE_KEY",
    SUPABASE_PUBLISHABLE_KEY
);
requireValue("SUPABASE_SECRET_KEY", SUPABASE_SECRET_KEY);
requireValue("PRO_ACCESS_CODE", PRO_ACCESS_CODE);

const allowedOrigins = (
    process.env.ALLOWED_ORIGINS ||
    "http://127.0.0.1:5500,http://localhost:5500"
)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

const supabaseAuth = createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false
        }
    }
);

const supabaseAdmin = createClient(
    SUPABASE_URL,
    SUPABASE_SECRET_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false
        }
    }
);

app.disable("x-powered-by");

app.use(
    cors({
        origin(origin, callback) {
            if (!origin || allowedOrigins.includes(origin)) {
                callback(null, true);
                return;
            }

            callback(new Error("Origin not allowed by CORS."));
        }
    })
);

app.use(express.json({ limit: "20kb" }));

function cleanText(value, maxLength) {
    return String(value ?? "")
        .replace(/\u0000/g, "")
        .trim()
        .slice(0, maxLength);
}

function readFields(body) {
    return {
        job: cleanText(body?.job, 120),
        experience: cleanText(body?.experience || "0", 20),
        details: cleanText(body?.details, 4000),
        jobDescription: cleanText(body?.jobDescription, 8000)
    };
}

function validateFields(fields) {
    if (!fields.job) {
        const error = new Error("Please select a profession.");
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

function getBearerToken(request) {
    const authorization = request.get("authorization") || "";
    const [scheme, token] = authorization.split(" ");

    if (scheme !== "Bearer" || !token) {
        return null;
    }

    return token;
}

async function requireAuthenticatedUser(request, response, next) {
    try {
        const token = getBearerToken(request);

        if (!token) {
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

async function consumeFreeGeneration(userId) {
    /*
     * Update the profile row directly instead of relying on an RPC.
     * The compare-and-swap condition prevents two simultaneous requests
     * from consuming the same counter value.
     */
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const { data: profile, error: readError } =
            await supabaseAdmin
                .from("profiles")
                .select("plan, generations_used")
                .eq("id", userId)
                .single();

        if (readError) {
            throw new Error(
                `Could not load generation count: ${readError.message}`
            );
        }

        const plan = profile?.plan || "Free";
        const used = Number(profile?.generations_used) || 0;

        if (String(plan).toLowerCase() === "pro") {
            return {
                allowed: true,
                plan: "Pro",
                generations_used: used,
                generations_remaining: null
            };
        }

        if (used >= 10) {
            return {
                allowed: false,
                plan: "Free",
                generations_used: used,
                generations_remaining: 0
            };
        }

        const nextUsed = used + 1;

        const { data: updatedRows, error: updateError } =
            await supabaseAdmin
                .from("profiles")
                .update({
                    generations_used: nextUsed
                })
                .eq("id", userId)
                .eq("generations_used", used)
                .select("plan, generations_used");

        if (updateError) {
            throw new Error(
                `Could not save generation count: ${updateError.message}`
            );
        }

        if (updatedRows?.length === 1) {
            return {
                allowed: true,
                plan: updatedRows[0].plan || "Free",
                generations_used:
                    Number(updatedRows[0].generations_used) ||
                    nextUsed,
                generations_remaining: Math.max(
                    10 -
                        (Number(
                            updatedRows[0].generations_used
                        ) || nextUsed),
                    0
                )
            };
        }
    }

    throw new Error(
        "The generation counter was busy. Please try again."
    );
}

async function refundFreeGeneration(userId) {
    const { data: profile, error: readError } =
        await supabaseAdmin
            .from("profiles")
            .select("plan, generations_used")
            .eq("id", userId)
            .single();

    if (readError) {
        console.error(
            "Could not load generation count for refund:",
            readError.message
        );
        return;
    }

    if (String(profile.plan).toLowerCase() === "pro") {
        return;
    }

    const used = Number(profile.generations_used) || 0;

    if (used <= 0) {
        return;
    }

    const { error: updateError } = await supabaseAdmin
        .from("profiles")
        .update({
            generations_used: used - 1
        })
        .eq("id", userId)
        .eq("generations_used", used);

    if (updateError) {
        console.error(
            "Could not refund generation:",
            updateError.message
        );
    }
}

async function askOllama(prompt) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);

    try {
        const response = await fetch(OLLAMA_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                model: OLLAMA_MODEL,
                prompt,
                stream: false,
                options: {
                    temperature: 0.7
                }
            }),
            signal: controller.signal
        });

        if (!response.ok) {
            const text = await response.text();
            throw new Error(
                `Ollama error ${response.status}: ${text}`
            );
        }

        const data = await response.json();
        const result = cleanText(data.response, 20000);

        if (!result) {
            throw new Error("Ollama returned an empty response.");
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

function buildResumePrompt(fields) {
    const jobDescription = fields.jobDescription
        ? `\nTarget job description:\n${fields.jobDescription}\n`
        : "";

    return `
You are a professional resume writer and ATS optimization expert.

Write exactly four strong resume bullet points.

Profession:
${fields.job}

Years of experience:
${fields.experience}

Candidate experience:
${fields.details}
${jobDescription}

Requirements:
- Return exactly four bullet points.
- Start each bullet with a strong action verb.
- Use concise, professional language.
- Tailor wording to the job description when supplied.
- Do not invent employers, qualifications, awards, numbers, or achievements.
- Start each bullet with •.
- Return only the four bullet points.
`.trim();
}

function buildCoverLetterPrompt(fields) {
    const jobDescription = fields.jobDescription
        ? `\nTarget job description:\n${fields.jobDescription}\n`
        : "";

    return `
You are an expert professional cover-letter writer.

Write a polished cover letter.

Target profession:
${fields.job}

Years of experience:
${fields.experience}

Candidate experience:
${fields.details}
${jobDescription}

Requirements:
- Write approximately 250 to 350 words.
- Begin with "Dear Hiring Manager,".
- Use a confident, natural, professional tone.
- Do not invent employers, qualifications, awards, numbers, or achievements.
- Do not include placeholders.
- End with "Sincerely,".
- Do not add a candidate name after "Sincerely,".
- Return only the completed cover letter.
`.trim();
}

function codesMatch(submittedCode, correctCode) {
    const submittedHash = crypto
        .createHash("sha256")
        .update(submittedCode)
        .digest();

    const correctHash = crypto
        .createHash("sha256")
        .update(correctCode)
        .digest();

    return crypto.timingSafeEqual(submittedHash, correctHash);
}

app.get("/", (request, response) => {
    response.json({
        ok: true,
        message: "ResumeAI backend is running.",
        model: OLLAMA_MODEL
    });
});

app.post(
    "/generate",
    requireAuthenticatedUser,
    async (request, response, next) => {
        let consumed = false;

        try {
            const fields = readFields(request.body);
            validateFields(fields);

            const allowance = await consumeFreeGeneration(
                request.user.id
            );

            if (!allowance.allowed) {
                return response.status(403).json({
                    code: "LIMIT_REACHED",
                    error:
                        "You have used all 10 free generations. Enter a Pro access code to continue.",
                    plan: allowance.plan || "Free",
                    generationsUsed:
                        Number(allowance.generations_used) || 10,
                    generationsRemaining: 0
                });
            }

            consumed =
                String(allowance.plan).toLowerCase() !== "pro";

            const result = await askOllama(
                buildResumePrompt(fields)
            );

            return response.json({
                result,
                plan: allowance.plan,
                generationsUsed:
                    Number(allowance.generations_used) || 0,
                generationsRemaining:
                    allowance.generations_remaining === null
                        ? null
                        : Number(
                              allowance.generations_remaining
                          )
            });
        } catch (error) {
            if (consumed) {
                await refundFreeGeneration(request.user.id);
            }

            next(error);
        }
    }
);

app.post(
    "/generate-cover-letter",
    requireAuthenticatedUser,
    async (request, response, next) => {
        try {
            const profile = await getProfile(request.user.id);
            const isPro =
                String(profile.plan).toLowerCase() === "pro";

            if (!isPro) {
                return response.status(403).json({
                    code: "PRO_REQUIRED",
                    error:
                        "Cover-letter generation requires Pro access."
                });
            }

            const fields = readFields(request.body);
            validateFields(fields);

            const result = await askOllama(
                buildCoverLetterPrompt(fields)
            );

            return response.json({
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
    requireAuthenticatedUser,
    async (request, response, next) => {
        try {
            const submittedCode = cleanText(
                request.body?.code,
                200
            );

            if (!submittedCode) {
                return response.status(400).json({
                    error: "Enter an access code."
                });
            }

            if (!codesMatch(submittedCode, PRO_ACCESS_CODE)) {
                return response.status(403).json({
                    error: "That access code is not valid."
                });
            }

            const { data, error } = await supabaseAdmin
                .from("profiles")
                .update({ plan: "Pro" })
                .eq("id", request.user.id)
                .select("username, plan, generations_used")
                .single();

            if (error) {
                throw new Error(
                    `Could not unlock Pro: ${error.message}`
                );
            }

            return response.json({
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
        next(error);
        return;
    }

    const status = Number(error.status) || 500;

    response.status(status).json({
        error:
            status >= 500
                ? error.message ||
                  "The request failed. Check the backend terminal."
                : error.message
    });
});

app.listen(PORT, () => {
    console.log(
        `ResumeAI server running at http://localhost:${PORT}`
    );
    console.log(`Ollama model: ${OLLAMA_MODEL}`);
});
