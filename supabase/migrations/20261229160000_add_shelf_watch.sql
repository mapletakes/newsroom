-- Watching a shared shelf together: everyone with the shelf's Watch page open
-- shares one video and its play, pause, seek and speed.
--
-- Part of the shared shelves module (20261229150000_add_shared_shelves.sql).

-- Stays on the shelf once watched, just marked.
alter table public.list_items add column if not exists watched_at timestamptz;

-- One playback state per shelf. It says where the video was at one instant
-- (`at`, server clock); while playing, each browser works out where it should
-- be now, so the time a message takes to arrive doesn't become a gap.
-- `version` only ever goes up, so a browser can tell old news from new.
create table if not exists public.shelf_watch_states (
  list_id uuid primary key references public.lists(id) on delete cascade,
  item_id uuid references public.list_items(id) on delete set null,
  playing boolean not null default false,
  position_s double precision not null default 0 check (position_s >= 0),
  rate double precision not null default 1 check (rate between 0.25 and 2),
  at timestamptz not null default now(),
  version bigint not null default 1,
  updated_by text
);
create index if not exists shelf_watch_states_item_idx on public.shelf_watch_states(item_id);

-- Who has the Watch page open, one row per tab. Rows go when the tab leaves,
-- or are ignored once their check-ins stop.
create table if not exists public.shelf_watch_viewers (
  list_id uuid not null references public.lists(id) on delete cascade,
  client_id uuid not null,
  account_id text not null,
  display_name text not null check (char_length(display_name) <= 100),
  seen_at timestamptz not null default now(),
  primary key (list_id, client_id)
);

-- Put a video on for everyone. It waits, paused at the start, so nobody
-- misses the opening while their player loads.
create or replace function public.shelf_watch_pick(p_list_id uuid, p_item_id uuid, p_by text)
returns setof public.shelf_watch_states
language sql
as $$
  insert into public.shelf_watch_states as w (list_id, item_id, updated_by)
  values (p_list_id, p_item_id, p_by)
  on conflict (list_id) do update set
    item_id = excluded.item_id, playing = false, position_s = 0, rate = 1, at = now(),
    updated_by = excluded.updated_by, version = w.version + 1
  returning *;
$$;

-- Play, pause, seek or speed. Last write wins, and the version bump is in the
-- same statement, so two people acting at once still end up on one agreed
-- state. No row comes back if the video was switched meanwhile.
create or replace function public.shelf_watch_set(
  p_list_id uuid, p_item_id uuid, p_playing boolean,
  p_position_s double precision, p_rate double precision, p_at timestamptz, p_by text
) returns setof public.shelf_watch_states
language sql
as $$
  update public.shelf_watch_states set
    playing = p_playing, position_s = p_position_s, rate = p_rate, at = p_at,
    updated_by = p_by, version = version + 1
  where list_id = p_list_id and item_id = p_item_id
  returning *;
$$;

-- Nobody is watching any more: hold the video where it had got to, or it would
-- "play" on and the next person in would land at the end.
create or replace function public.shelf_watch_hold(p_list_id uuid, p_until timestamptz)
returns void
language sql
as $$
  update public.shelf_watch_states w set
    position_s = case when i.reached >= i.duration - 1 then 0 else i.reached end,
    playing = false, at = now(), updated_by = null, version = w.version + 1
  from (
    select s.list_id,
      s.position_s + greatest(0, extract(epoch from (p_until - s.at))) * s.rate as reached,
      li.duration_seconds as duration
    from public.shelf_watch_states s left join public.list_items li on li.id = s.item_id
    where s.list_id = p_list_id
  ) i
  where w.list_id = i.list_id and w.playing;
$$;

create or replace function public.shelf_watch_join(
  p_list_id uuid, p_client_id uuid, p_account_id text, p_display_name text, p_stale_s integer
) returns void
language plpgsql
as $$
declare
  last_seen timestamptz;
begin
  -- One join or leave at a time per shelf, so two can't both think they're first.
  perform 1 from public.lists where id = p_list_id for update;
  select max(seen_at) into last_seen from public.shelf_watch_viewers where list_id = p_list_id;
  delete from public.shelf_watch_viewers
    where list_id = p_list_id and seen_at < now() - make_interval(secs => p_stale_s);
  if not exists (
    select 1 from public.shelf_watch_viewers where list_id = p_list_id and client_id <> p_client_id
  ) then
    perform public.shelf_watch_hold(p_list_id, last_seen);
  end if;
  insert into public.shelf_watch_viewers (list_id, client_id, account_id, display_name)
  values (p_list_id, p_client_id, p_account_id, p_display_name)
  on conflict (list_id, client_id) do update
    set account_id = excluded.account_id, display_name = excluded.display_name, seen_at = now();
end;
$$;

create or replace function public.shelf_watch_leave(p_list_id uuid, p_client_id uuid, p_account_id text)
returns void
language plpgsql
as $$
begin
  perform 1 from public.lists where id = p_list_id for update;
  delete from public.shelf_watch_viewers
    where list_id = p_list_id and client_id = p_client_id and account_id = p_account_id;
  if found and not exists (select 1 from public.shelf_watch_viewers where list_id = p_list_id) then
    perform public.shelf_watch_hold(p_list_id, now());
  end if;
end;
$$;

-- Service-role only, like every other table here. Access is enforced in
-- /api/lists/[id]/watch.
alter table public.shelf_watch_states enable row level security;
alter table public.shelf_watch_viewers enable row level security;
