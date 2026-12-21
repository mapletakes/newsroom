-- Subathon counter: one combined sub/gift-sub total across several Twitch
-- channels. The channels don't have to use Broadside: subs are read from
-- public chat by the browser source and the control page, which report them to
-- /api/subathon/report. Several copies report at once; the unique event_key is
-- what makes each sub count once.
--
-- subathon_enabled is the super-admin module switch (lib/admin.ts
-- CHANNEL_MODULES).
alter table public.streams add column if not exists subathon_enabled boolean default false;

create table if not exists public.subathon_events (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.streams(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  goal integer check (goal is null or goal between 1 and 1000000),
  -- Null until started. Only subs between the two count.
  started_at timestamptz,
  ended_at timestamptz,
  -- Secrets for the two overlay links. count_key may also report subs;
  -- view_key, the one shared with other streamers, can only read the totals.
  count_key text not null unique,
  view_key text not null unique,
  created_at timestamptz not null default now()
);

-- One open event per stream.
create unique index if not exists subathon_events_open_idx
  on public.subathon_events(stream_id) where ended_at is null;
create index if not exists subathon_events_stream_idx
  on public.subathon_events(stream_id, created_at desc);

create table if not exists public.subathon_channels (
  event_id uuid not null references public.subathon_events(id) on delete cascade,
  twitch_user_id text not null,
  login text not null,
  display_name text not null,
  -- When a reader last said it was in this channel's chat.
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (event_id, twitch_user_id)
);

create table if not exists public.subathon_subs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.subathon_events(id) on delete cascade,
  -- Null only for a manual correction that isn't about one channel.
  twitch_user_id text,
  -- Twitch's id for the chat notice, or a random one for manual corrections.
  event_key text not null,
  kind text not null check (kind in ('sub', 'resub', 'gift', 'gift_bomb', 'manual')),
  tier text check (tier is null or tier in ('prime', '1000', '2000', '3000')),
  -- Negative only for manual corrections.
  amount integer not null check (amount <> 0 and (kind = 'manual' or amount > 0)),
  -- Ties a gift bomb to the notices for each of its recipients.
  gift_id text,
  -- Who subscribed or paid for the gifts. Gift recipients aren't stored.
  user_login text,
  user_name text,
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (event_id, event_key),
  foreign key (event_id, twitch_user_id)
    references public.subathon_channels(event_id, twitch_user_id) on delete cascade
);

create index if not exists subathon_subs_recent_idx
  on public.subathon_subs(event_id, occurred_at desc);
create index if not exists subathon_subs_gift_idx
  on public.subathon_subs(event_id, gift_id) where gift_id is not null;

-- Totals per channel (null channel: corrections not tied to one). Twitch
-- announces a gift bomb once for the bomb and once per recipient, so each gift
-- counts as whichever says more: that never doubles, and still counts right if
-- one of the two was missed.
create or replace function public.subathon_totals(p_event_id uuid)
returns table (twitch_user_id text, total bigint)
language sql
stable
set search_path = ''
as $$
  select t.twitch_user_id, sum(t.n)::bigint
  from (
    select s.twitch_user_id, s.amount::bigint as n
    from public.subathon_subs s
    where s.event_id = p_event_id and s.gift_id is null
    union all
    select s.twitch_user_id,
      greatest(
        coalesce(max(s.amount) filter (where s.kind = 'gift_bomb'), 0),
        coalesce(sum(s.amount) filter (where s.kind = 'gift'), 0)
      )
    from public.subathon_subs s
    where s.event_id = p_event_id and s.gift_id is not null
    group by s.twitch_user_id, s.gift_id
  ) t
  group by t.twitch_user_id;
$$;

-- Latest entries, leaving out the per-recipient rows of a bomb already listed.
create or replace function public.subathon_recent(p_event_id uuid, p_limit integer)
returns setof public.subathon_subs
language sql
stable
set search_path = ''
as $$
  select s.*
  from public.subathon_subs s
  where s.event_id = p_event_id
    and (s.kind <> 'gift' or not exists (
      select 1 from public.subathon_subs b
      where b.event_id = s.event_id and b.gift_id = s.gift_id and b.kind = 'gift_bomb'
    ))
  order by s.occurred_at desc, s.id
  limit p_limit;
$$;

revoke execute on function public.subathon_totals(uuid) from public, anon, authenticated;
revoke execute on function public.subathon_recent(uuid, integer) from public, anon, authenticated;
grant execute on function public.subathon_totals(uuid) to service_role;
grant execute on function public.subathon_recent(uuid, integer) to service_role;

-- Service-role only, like every other table here. Access is enforced in the
-- API routes.
alter table public.subathon_events enable row level security;
alter table public.subathon_channels enable row level security;
alter table public.subathon_subs enable row level security;
