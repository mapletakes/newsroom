-- Stream control phase 5: hype train surprises.
--
-- Rules like "when the hype train reaches level 5, show Fog" or "when it
-- ends, switch to Thanks". The streamer writes their own, and mods the
-- streamer trusts with it write theirs. Mod rules are hidden from the
-- streamer: they see how many there are and who wrote them, and can pause or
-- delete them, but the API never shows them what one does. Mods see the
-- streamer's rules but only change their own side's.
--
-- Rules fire from Twitch's channel.hype_train.* EventSub notifications (v2,
-- which need the broadcaster's channel:read:hype_train scope). Firing a rule
-- queues an ordinary stream_control_commands row, so the relay, its two write
-- actions and the action record are all unchanged.

-- Per-mod grant, set by the streamer like the other two.
alter table public.moderators add column if not exists can_manage_rules boolean not null default false;

-- The streamer's off switch for every mod rule at once, and whether the hype train
-- subscription is running ('off' | 'active' | 'needs_reconnect' | 'stopped').
alter table public.streams add column if not exists stream_control_rules_paused boolean not null default false;
alter table public.streams add column if not exists stream_control_hype_status text not null default 'off';
alter table public.streams add column if not exists stream_control_hype_status_at timestamptz;

create table if not exists public.stream_control_rules (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.streams(id) on delete cascade,
  -- 'level': fires when a train reaches `level` or higher. 'end': when it ends.
  trigger text not null check (trigger in ('level', 'end')),
  level int check (level is null or (level between 1 and 100)),
  -- The command it queues, in the shape stream_control_commands uses.
  kind text not null check (kind in ('switch_scene', 'set_visibility')),
  args jsonb not null,
  -- The scene or source name when the rule was written, for the editor and the
  -- record, since Streamlabs ids mean nothing to a person.
  target_name text check (target_name is null or char_length(target_name) <= 200),
  note text check (note is null or char_length(note) <= 200),
  enabled boolean not null default true,
  -- Whose side the rule is on: 'mod' rules are hidden from the streamer.
  author_role text not null check (author_role in ('streamer', 'mod')),
  created_by_account_id text not null,
  created_by_login text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((trigger = 'level') = (level is not null))
);

create index if not exists stream_control_rules_stream_idx on public.stream_control_rules(stream_id);

-- Which rules have fired for which train. The primary key is the claim: Twitch
-- sends several progress notifications per level and retries deliveries, and
-- only the insert that wins queues the command.
create table if not exists public.stream_control_rule_firings (
  rule_id uuid not null references public.stream_control_rules(id) on delete cascade,
  train_id text not null check (char_length(train_id) <= 200),
  fired_at timestamptz not null default now(),
  primary key (rule_id, train_id)
);

create index if not exists stream_control_rule_firings_fired_idx on public.stream_control_rule_firings(fired_at);

alter table public.stream_control_rules enable row level security;
alter table public.stream_control_rule_firings enable row level security;
