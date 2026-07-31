(() => {
    const config = window.RESUME_AI_CONFIG;

    if (!config) {
        throw new Error("ResumeAI configuration was not loaded.");
    }

    if (!window.supabase?.createClient) {
        throw new Error("The Supabase browser library was not loaded.");
    }

    window.supabaseClient = window.supabase.createClient(
        config.SUPABASE_URL,
        config.SUPABASE_PUBLISHABLE_KEY,
        {
            auth: {
                persistSession: true,
                autoRefreshToken: true,
                detectSessionInUrl: true,
                flowType: "pkce"
            }
        }
    );
})();
