-- user_prefs was the one table the baseline never enabled row level security
-- on, which leaves it readable and writable with the public anon key under
-- Supabase's default grants. Nothing but the service role (which bypasses RLS)
-- uses it, so no policies are needed. Safe to apply before or after deploying.
alter table public.user_prefs enable row level security;
