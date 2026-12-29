-- Shared shelves: a streamer invites other streamers to a shelf, and everyone
-- on it can add, remove and reorder. Only the owner can delete the shelf,
-- remove people or reset the invite link.
--
-- shared_shelves_enabled is the super-admin module switch (lib/admin.ts
-- CHANNEL_MODULES). Only the shelf's owner needs it. Turning it off suspends
-- everyone else's access without forgetting who was invited.
alter table public.streams add column if not exists shared_shelves_enabled boolean not null default false;

-- The "invite to edit" link. Separate from share_token, which is the public,
-- read-only copy of a shelf and must never let anyone edit.
alter table public.lists add column if not exists invite_token text unique;

-- Members are channels rather than sign-ins: an email account that later links
-- Twitch changes its account id but keeps its stream row. Only the streamer of
-- that channel gets in, not their mods (lib/shelf-access.ts).
create table if not exists public.list_members (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.lists(id) on delete cascade,
  stream_id uuid not null references public.streams(id) on delete cascade,
  joined_at timestamptz not null default now(),
  unique (list_id, stream_id)
);
create index if not exists list_members_stream_idx on public.list_members(stream_id);

-- Service-role only, like every other table here. Access is enforced in the
-- API routes.
alter table public.list_members enable row level security;
