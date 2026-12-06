-- Raid tracking: every raid into and out of a channel, from Twitch's
-- channel.raid events, plus one row per other channel so later phases can tag
-- them and pick where to raid next. Twitch has no raid history endpoint, so
-- tracking starts when the module is switched on.
--
-- raids_enabled is the super-admin module switch (lib/admin.ts
-- CHANNEL_MODULES). channel.raid needs no OAuth scope, so turning it on works
-- for every account without a reconnect. raids_status says whether Twitch is
-- actually sending events, so the page can say plainly when it isn't.
alter table public.streams add column if not exists raids_enabled boolean default false;
alter table public.streams add column if not exists raids_status text not null default 'off'
  check (raids_status in ('off', 'active', 'stopped'));
alter table public.streams add column if not exists raids_status_at timestamptz;

-- Another channel, as seen from one streamer's side. The counts are kept by
-- the trigger below so the directory never has to count the whole log.
create table if not exists public.raid_channels (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.streams(id) on delete cascade,
  twitch_user_id text not null,
  login text not null,
  display_name text not null,
  profile_image_url text,
  times_raided_out integer not null default 0,
  last_raided_out_at timestamptz,
  times_raided_in integer not null default 0,
  last_raided_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (stream_id, twitch_user_id)
);

create table if not exists public.raids (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.streams(id) on delete cascade,
  channel_id uuid not null references public.raid_channels(id) on delete cascade,
  -- 'in': they raided us. 'out': we raided them.
  direction text not null check (direction in ('in', 'out')),
  viewers integer not null default 0 check (viewers >= 0),
  -- What the other channel was streaming when the raid happened, looked up
  -- right after the event (the event itself doesn't carry it).
  category text check (category is null or char_length(category) <= 200),
  stream_title text check (stream_title is null or char_length(stream_title) <= 300),
  occurred_at timestamptz not null,
  source text not null default 'twitch' check (source in ('twitch', 'manual', 'import')),
  -- The webhook delivery id, so a retried delivery is one row. Null for raids
  -- added by hand.
  twitch_event_id text,
  created_at timestamptz not null default now(),
  unique (stream_id, twitch_event_id)
);

create index if not exists raids_stream_occurred_idx
  on public.raids(stream_id, occurred_at desc);
create index if not exists raids_stream_direction_idx
  on public.raids(stream_id, direction, occurred_at desc);
create index if not exists raids_channel_idx
  on public.raids(channel_id, occurred_at desc);

-- Recounts one channel from its raids. Recounting (rather than +1/-1) keeps
-- the numbers right through deletes, edits and imports in any order.
create or replace function public.refresh_raid_channel_counts(p_channel_id uuid)
returns void
language sql
as $$
  update public.raid_channels c set
    times_raided_out = s.out_count,
    last_raided_out_at = s.out_last,
    times_raided_in = s.in_count,
    last_raided_in_at = s.in_last,
    updated_at = now()
  from (
    select
      count(*) filter (where direction = 'out') as out_count,
      max(occurred_at) filter (where direction = 'out') as out_last,
      count(*) filter (where direction = 'in') as in_count,
      max(occurred_at) filter (where direction = 'in') as in_last
    from public.raids
    where channel_id = p_channel_id
  ) s
  where c.id = p_channel_id;
$$;

create or replace function public.raids_refresh_counts()
returns trigger
language plpgsql
as $$
begin
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.refresh_raid_channel_counts(new.channel_id);
  end if;
  if tg_op in ('DELETE', 'UPDATE') and (tg_op = 'DELETE' or old.channel_id is distinct from new.channel_id) then
    perform public.refresh_raid_channel_counts(old.channel_id);
  end if;
  return null;
end;
$$;

drop trigger if exists raids_refresh_counts on public.raids;
create trigger raids_refresh_counts
  after insert or update or delete on public.raids
  for each row execute function public.raids_refresh_counts();

-- Service-role only, like every other table here. Access is enforced in the
-- API routes.
alter table public.raid_channels enable row level security;
alter table public.raids enable row level security;
