-- Subathon goals: several per event, each with a label and a sub total, in
-- place of the single unlabelled goal. A list of {"label", "total"} sorted by
-- total; the API route validates it (lib/subathon-shared.ts cleanGoals).
--
-- The old goal column stays so the previous version of the site keeps working
-- until this one is deployed. Nothing reads it after that.
alter table public.subathon_events add column if not exists goals jsonb not null default '[]'::jsonb
  check (jsonb_typeof(goals) = 'array');

update public.subathon_events
  set goals = jsonb_build_array(jsonb_build_object('label', 'Goal', 'total', goal))
  where goal is not null and goals = '[]'::jsonb;
