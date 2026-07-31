require("dotenv").config();

const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { createClient } = require("@supabase/supabase-js");

const app = express();

const PORT = Number(process.env.PORT || 3000);
const FREE_LIMIT = 10;
const WINDOW_DAYS = 30;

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

const APP_URL = String(
    process.env.APP_URL ||
        "https://resume-bullet-generator-a9pu.vercel.app"
).replace(/\/$/, "");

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

const allowedOrigins = [
    APP_URL,
    ...(process.env.ALLOWED_ORIGINS ||
        "http://127.0.0.1:5500,http://localhost:5500")
        .split(",")
        .map(origin => origin.trim().replace(/\/$/, ""))
        .filter(Boolean)
].filter((origin, index, values) => values.indexOf(origin) === index);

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

app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use((request, response, next) => {
    request.requestId = crypto.randomUUID();
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cache-Control", "no-store");

    const startedAt = Date.now();

    response.on("finish", () => {
        console.log(
            JSON.stringify({
                requestId: request.requestId,
                method: request.method,
                path: request.path,
                status: response.statusCode,
                userId: request.user?.id || null,
                durationMs: Date.now() - startedAt
            })
        );
    });

    next();
});

app.use(
    cors({
        origin(origin, callback) {
            const normalizedOrigin = String(origin || "").replace(/\/$/, "");

            if (!origin || allowedOrigins.includes(normalizedOrigin)) {
                return callback(null, true);
            }

            const error = new Error("Origin not allowed by CORS.");
            error.status = 403;
            error.code = "CORS_DENIED";
            return callback(error);
        },
        methods: ["GET", "POST", "PATCH", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
        maxAge: 86400
    })
);

app.use(express.json({ limit: "32kb" }));

function createRateLimiter({ windowMs, max, prefix, key }) {
    const buckets = new Map();

    const cleanupTimer = setInterval(() => {
        const now = Date.now();

        for (const [bucketKey, bucket] of buckets.entries()) {
            if (bucket.resetAt <= now) {
                buckets.delete(bucketKey);
            }
        }
    }, Math.min(windowMs, 60000));

    cleanupTimer.unref();

    return (request, response, next) => {
        const identity = key
            ? key(request)
            : request.user?.id || request.ip || "unknown";
        const bucketKey = `${prefix}:${identity}`;
        const now = Date.now();
        let bucket = buckets.get(bucketKey);

        if (!bucket || bucket.resetAt <= now) {
            bucket = {
                count: 0,
                resetAt: now + windowMs
            };
            buckets.set(bucketKey, bucket);
        }

        bucket.count += 1;

        response.setHeader("RateLimit-Limit", String(max));
        response.setHeader(
            "RateLimit-Remaining",
            String(Math.max(max - bucket.count, 0))
        );
        response.setHeader(
            "RateLimit-Reset",
            String(Math.ceil(bucket.resetAt / 1000))
        );

        if (bucket.count > max) {
            response.setHeader(
                "Retry-After",
                String(Math.ceil((bucket.resetAt - now) / 1000))
            );

            return response.status(429).json({
                code: "RATE_LIMITED",
                error: "Too many requests. Wait a moment and try again."
            });
        }

        next();
    };
}

const generalLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 160,
    prefix: "general",
    key: request => request.ip || "unknown"
});

const generationLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    prefix: "generation"
});

const sensitiveLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 12,
    prefix: "sensitive"
});

app.use(generalLimiter);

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
        const error = new Error("Enter a profession or target role.");
        error.status = 400;
        throw error;
    }

    if (!fields.details) {
        const error = new Error("Describe your work experience.");
        error.status = 400;
        throw error;
    }
}

async function authenticate(request, response, next) {
    try {
        const authorization = request.get("authorization") || "";
        const [scheme, token] = authorization.split(" ");

        if (scheme !== "Bearer" || !token) {
            return response.status(401).json({
                code: "AUTH_REQUIRED",
                error: "Sign in to continue."
            });
        }

        const {
            data: { user },
            error
        } = await supabaseAuth.auth.getUser(token);

        if (error || !user) {
            return response.status(401).json({
                code: "INVALID_SESSION",
                error: "Your session is invalid or expired."
            });
        }

        if (!user.email_confirmed_at) {
            return response.status(403).json({
                code: "EMAIL_NOT_VERIFIED",
                error: "Confirm your email before continuing."
            });
        }

        request.user = user;
        request.accessToken = token;
        next();
    } catch (error) {
        next(error);
    }
}

async function getProfile(user) {
    const { data, error } = await supabaseAdmin
        .from("profiles")
        .select(
            "username, plan, generations_used, generation_window_started_at, generation_window_ends_at, created_at"
        )
        .eq("id", user.id)
        .maybeSingle();

    if (error) {
        throw new Error(`Could not load profile: ${error.message}`);
    }

    if (data) {
        return data;
    }

    const requestedUsername = clean(
        user.user_metadata?.username || user.email?.split("@")[0] || "User",
        40
    );
    const username = requestedUsername.length >= 2
        ? requestedUsername
        : "User";

    const { data: created, error: createError } = await supabaseAdmin
        .from("profiles")
        .insert({
            id: user.id,
            username: username || "User",
            plan: "Free"
        })
        .select(
            "username, plan, generations_used, generation_window_started_at, generation_window_ends_at, created_at"
        )
        .single();

    if (createError) {
        throw new Error(`Could not create profile: ${createError.message}`);
    }

    return created;
}

async function ensureCurrentWindow(user) {
    let profile = await getProfile(user);

    if (
        String(profile.plan).toLowerCase() !== "pro" &&
        new Date(profile.generation_window_ends_at).getTime() <= Date.now()
    ) {
        const now = new Date();
        const endsAt = new Date(
            now.getTime() + WINDOW_DAYS * 24 * 60 * 60 * 1000
        );

        const { data, error } = await supabaseAdmin
            .from("profiles")
            .update({
                generations_used: 0,
                generation_window_started_at: now.toISOString(),
                generation_window_ends_at: endsAt.toISOString(),
                updated_at: now.toISOString()
            })
            .eq("id", user.id)
            .lte(
                "generation_window_ends_at",
                new Date().toISOString()
            )
            .select(
                "username, plan, generations_used, generation_window_started_at, generation_window_ends_at, created_at"
            )
            .maybeSingle();

        if (error) {
            throw new Error(
                `Could not reset generation allowance: ${error.message}`
            );
        }

        profile = data || (await getProfile(user));
    }

    return profile;
}

function profilePayload(profile, user) {
    const isPro = String(profile.plan).toLowerCase() === "pro";
    const used = Number(profile.generations_used) || 0;

    return {
        username: profile.username || "User",
        plan: isPro ? "Pro" : "Free",
        generationsUsed: used,
        generationsRemaining: isPro
            ? null
            : Math.max(FREE_LIMIT - used, 0),
        generationWindowStartedAt:
            profile.generation_window_started_at || null,
        generationWindowEndsAt: profile.generation_window_ends_at || null,
        createdAt: profile.created_at || null,
        email: user.email || null,
        emailVerified: Boolean(user.email_confirmed_at)
    };
}

async function consumeGeneration(userId) {
    const { data, error } = await supabaseAdmin.rpc(
        "consume_generation",
        { p_user_id: userId }
    );

    if (error) {
        throw new Error(
            `Could not reserve a generation: ${error.message}. Run the replacement supabase-setup.sql file in Supabase.`
        );
    }

    const allowance = Array.isArray(data) ? data[0] : data;

    if (!allowance) {
        throw new Error("The generation allowance returned no result.");
    }

    return {
        allowed: Boolean(allowance.allowed),
        plan: allowance.plan || "Free",
        used: Number(allowance.generations_used) || 0,
        remaining:
            allowance.generations_remaining === null
                ? null
                : Number(allowance.generations_remaining) || 0,
        windowStartedAt:
            allowance.generation_window_started_at || null,
        windowEndsAt: allowance.generation_window_ends_at || null,
        consumed: Boolean(allowance.consumed)
    };
}

async function refundGeneration(userId) {
    try {
        const { error } = await supabaseAdmin.rpc(
            "refund_generation",
            { p_user_id: userId }
        );

        if (error) {
            throw error;
        }
    } catch (error) {
        console.error("Generation refund failed:", error.message);
    }
}

function extractAIText(data) {
    const content = data?.choices?.[0]?.message?.content;

    if (typeof content === "string") {
        return content;
    }

    if (Array.isArray(content)) {
        return content
            .map(part => (typeof part === "string" ? part : part?.text || ""))
            .join("\n");
    }

    return "";
}

async function askAI(prompt, maxTokens) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);

    try {
        const response = await fetch(
            "https://openrouter.ai/api/v1/chat/completions",
            {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${OPENROUTER_API_KEY}`,
                    "Content-Type": "application/json",
                    "HTTP-Referer": APP_URL,
                    "X-OpenRouter-Title": "ResumeAI"
                },
                body: JSON.stringify({
                    model: OPENROUTER_MODEL,
                    messages: [
                        {
                            role: "system",
                            content:
                                "You are a precise professional career-writing assistant. Follow the user's formatting requirements and never invent facts."
                        },
                        {
                            role: "user",
                            content: prompt
                        }
                    ],
                    temperature: 0.6,
                    max_tokens: maxTokens
                }),
                signal: controller.signal
            }
        );

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            const providerMessage = clean(data?.error?.message, 500);
            const error = new Error(
                providerMessage ||
                    `The AI provider returned status ${response.status}.`
            );
            error.status = response.status === 429 ? 503 : 502;
            throw error;
        }

        const result = clean(extractAIText(data), 20000);

        if (!result) {
            const error = new Error("The AI returned an empty response.");
            error.status = 502;
            throw error;
        }

        return result;
    } catch (error) {
        if (error.name === "AbortError") {
            const timeoutError = new Error(
                "The AI request timed out. Try again."
            );
            timeoutError.status = 504;
            throw timeoutError;
        }

        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

function resumePrompt(fields) {
    return `
Write exactly four strong resume bullet points.

Profession or target role:
${fields.job}

Years of experience:
${fields.experience}

Candidate experience:
${fields.details}

${
    fields.jobDescription
        ? `Target job description:\n${fields.jobDescription}`
        : "No target job description was supplied."
}

Requirements:
- Return exactly four bullet points.
- Start each bullet with a strong action verb.
- Use concise professional language suitable for an ATS-friendly resume.
- Tailor the bullets to the supplied job description when present.
- Do not invent employers, qualifications, numbers, awards, or achievements.
- Start each bullet with •.
- Return only the four bullet points.
`.trim();
}

function coverLetterPrompt(fields) {
    return `
Write a polished cover letter for this profession or target role:
${fields.job}

Years of experience:
${fields.experience}

Candidate experience:
${fields.details}

${
    fields.jobDescription
        ? `Target job description:\n${fields.jobDescription}`
        : "No target job description was supplied."
}

Requirements:
- Write approximately 250 to 350 words.
- Begin with "Dear Hiring Manager,".
- Use a confident, natural, professional tone.
- Connect the candidate's supplied experience to the target role.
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

    return crypto.timingSafeEqual(submittedHash, correctHash);
}

app.get("/", (request, response) => {
    response.json({
        ok: true,
        message: "ResumeAI backend is running.",
        model: OPENROUTER_MODEL,
        freeGenerationLimit: FREE_LIMIT,
        freeGenerationWindowDays: WINDOW_DAYS
    });
});

app.get("/profile", authenticate, async (request, response, next) => {
    try {
        const profile = await ensureCurrentWindow(request.user);
        response.json({
            profile: profilePayload(profile, request.user)
        });
    } catch (error) {
        next(error);
    }
});

app.post(
    "/generate",
    authenticate,
    generationLimiter,
    async (request, response, next) => {
        let consumed = false;

        try {
            const fields = readFields(request.body);
            validateFields(fields);

            const allowance = await consumeGeneration(request.user.id);

            if (!allowance.allowed) {
                return response.status(403).json({
                    code: "LIMIT_REACHED",
                    error:
                        "You have used all 10 free generations for the current 30-day window.",
                    plan: allowance.plan,
                    generationsUsed: allowance.used,
                    generationsRemaining: 0,
                    resetAt: allowance.windowEndsAt
                });
            }

            consumed = allowance.consumed;

            const result = await askAI(resumePrompt(fields), 700);

            response.json({
                result,
                plan: allowance.plan,
                generationsUsed: allowance.used,
                generationsRemaining: allowance.remaining,
                generationWindowStartedAt: allowance.windowStartedAt,
                generationWindowEndsAt: allowance.windowEndsAt,
                resetAt: allowance.windowEndsAt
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
    generationLimiter,
    async (request, response, next) => {
        try {
            const profile = await ensureCurrentWindow(request.user);

            if (String(profile.plan).toLowerCase() !== "pro") {
                return response.status(403).json({
                    code: "PRO_REQUIRED",
                    error: "Cover-letter generation requires Pro access."
                });
            }

            const fields = readFields(request.body);
            validateFields(fields);

            const result = await askAI(coverLetterPrompt(fields), 1300);

            response.json({
                result,
                plan: "Pro",
                generationsUsed: Number(profile.generations_used) || 0,
                generationsRemaining: null,
                generationWindowStartedAt:
                    profile.generation_window_started_at || null,
                generationWindowEndsAt:
                    profile.generation_window_ends_at || null
            });
        } catch (error) {
            next(error);
        }
    }
);

app.post(
    "/redeem-access-code",
    authenticate,
    sensitiveLimiter,
    async (request, response, next) => {
        try {
            const submittedCode = clean(request.body?.code, 200);

            if (!submittedCode) {
                return response.status(400).json({
                    error: "Enter an access code."
                });
            }

            if (!codesMatch(submittedCode, PRO_ACCESS_CODE)) {
                return response.status(403).json({
                    code: "INVALID_ACCESS_CODE",
                    error: "That access code is not valid."
                });
            }

            const { data, error } = await supabaseAdmin
                .from("profiles")
                .update({
                    plan: "Pro",
                    updated_at: new Date().toISOString()
                })
                .eq("id", request.user.id)
                .select(
                    "username, plan, generations_used, generation_window_started_at, generation_window_ends_at, created_at"
                )
                .single();

            if (error) {
                throw new Error(`Could not unlock Pro: ${error.message}`);
            }

            response.json({
                message: "Pro access unlocked.",
                profile: profilePayload(data, request.user)
            });
        } catch (error) {
            next(error);
        }
    }
);

app.patch(
    "/account/username",
    authenticate,
    sensitiveLimiter,
    async (request, response, next) => {
        try {
            const username = clean(request.body?.username, 40);

            if (username.length < 2 || username.length > 40) {
                return response.status(400).json({
                    error: "Username must contain 2 to 40 characters."
                });
            }

            if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(username)) {
                return response.status(400).json({
                    error:
                        "Username may contain letters, numbers, spaces, dots, underscores, and hyphens."
                });
            }

            const { data, error } = await supabaseAdmin
                .from("profiles")
                .update({
                    username,
                    updated_at: new Date().toISOString()
                })
                .eq("id", request.user.id)
                .select(
                    "username, plan, generations_used, generation_window_started_at, generation_window_ends_at, created_at"
                )
                .single();

            if (error) {
                throw new Error(`Could not update username: ${error.message}`);
            }

            const { error: metadataError } =
                await supabaseAdmin.auth.admin.updateUserById(
                    request.user.id,
                    {
                        user_metadata: {
                            ...(request.user.user_metadata || {}),
                            username
                        }
                    }
                );

            if (metadataError) {
                console.error(
                    "Auth metadata username sync failed:",
                    metadataError.message
                );
            }

            response.json({
                message: "Username updated.",
                profile: profilePayload(data, request.user)
            });
        } catch (error) {
            next(error);
        }
    }
);

app.post(
    "/account/delete",
    authenticate,
    sensitiveLimiter,
    async (request, response, next) => {
        try {
            const confirmation = clean(request.body?.confirmation, 20);

            if (confirmation !== "DELETE") {
                return response.status(400).json({
                    error: "Type DELETE exactly to confirm account deletion."
                });
            }

            const { error } = await supabaseAdmin.auth.admin.deleteUser(
                request.user.id
            );

            if (error) {
                throw new Error(`Could not delete account: ${error.message}`);
            }

            response.json({
                message: "Account permanently deleted."
            });
        } catch (error) {
            next(error);
        }
    }
);

app.use((request, response) => {
    response.status(404).json({
        error: "Endpoint not found."
    });
});

app.use((error, request, response, next) => {
    console.error({
        requestId: request.requestId,
        message: error.message,
        stack: process.env.NODE_ENV === "production" ? undefined : error.stack
    });

    if (response.headersSent) {
        return next(error);
    }

    const status = Number(error.status) || 500;

    response.status(status).json({
        code: error.code || undefined,
        error:
            status >= 500
                ? error.message || "The server could not complete the request."
                : error.message
    });
});

app.listen(PORT, () => {
    console.log(`ResumeAI server running on port ${PORT}`);
    console.log(`OpenRouter model: ${OPENROUTER_MODEL}`);
    console.log(`Allowed origins: ${allowedOrigins.join(", ")}`);
});
