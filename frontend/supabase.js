/*
Replace the two values below with the same Supabase Project URL and
publishable/anon key from your current working supabase.js file.

A publishable or legacy anon key is safe to use here when RLS is enabled.
Never put a Supabase secret key or service_role key in this browser file.
*/

const SUPABASE_URL = "https://wervqvmbsdzkllbeerej.supabase.co";
const SUPABASE_PUBLISHABLE_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndlcnZxdm1ic2R6a2xsYmVlcmVqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODUzMzMxMzQsImV4cCI6MjEwMDkwOTEzNH0.t2PHJT2Om1U-4mpwgN1Jl7gHANpLvQPQFKsup1nr2iw";

if (
    SUPABASE_URL.includes("PASTE_") ||
    SUPABASE_PUBLISHABLE_KEY.includes("PASTE_")
) {
    console.warn(
        "ResumeAI: Add your Supabase URL and publishable key to supabase.js."
    );
}

window.supabaseClient = supabase.createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY
);
