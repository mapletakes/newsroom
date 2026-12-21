-- Subathon overlay: a design of its own, and a picture per goal.

-- Null follows the main overlay's theme (lib/subathon-design.ts).
alter table public.streams add column if not exists subathon_design jsonb;

-- Goal pictures, 128x128 PNGs made by the browser. A goal in
-- subathon_events.goals names its picture's id. Kept out of the goals
-- themselves because overlays refetch those every few seconds.
create table if not exists public.subathon_images (
  id uuid primary key,
  event_id uuid not null references public.subathon_events(id) on delete cascade,
  png_base64 text not null check (char_length(png_base64) <= 140000),
  created_at timestamptz not null default now()
);
create index if not exists subathon_images_event_idx on public.subathon_images(event_id);

-- Service-role only. Pictures are served by /api/subathon/image/<id>.
alter table public.subathon_images enable row level security;
