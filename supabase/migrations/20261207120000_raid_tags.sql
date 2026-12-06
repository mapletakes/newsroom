-- Raid tracking phase 2: the channel directory. Tags belong to channels, not
-- to single raids (an "animals" channel stays one), and each streamer keeps
-- their own tag list. The streamer and all their mods can edit them.

-- Notes, and a switch to keep a channel out of the coming raid picker.
alter table public.raid_channels add column if not exists notes text not null default ''
  check (char_length(notes) <= 1000);
alter table public.raid_channels add column if not exists no_suggest boolean not null default false;
-- What they streamed in their most recent raid either way, kept by the count
-- trigger, so the directory can say "usually: Animals & Nature" at a glance.
alter table public.raid_channels add column if not exists last_category text;
-- 'raid' for channels that came from a raid, 'manual' for ones added to the
-- directory by hand before ever raiding (so they can be tagged and picked).
alter table public.raid_channels add column if not exists added_by text not null default 'raid'
  check (added_by in ('raid', 'manual'));

create table if not exists public.raid_tags (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.streams(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 32),
  -- One of the theme colours (lib/raids-shared.ts TAG_COLORS); null is plain.
  color text check (color is null or color in ('ink', 'rust', 'ochre', 'moss', 'slate')),
  created_at timestamptz not null default now()
);

-- "Music" and "music" are the same tag.
create unique index if not exists raid_tags_stream_name_idx
  on public.raid_tags(stream_id, lower(name));

create table if not exists public.raid_channel_tags (
  channel_id uuid not null references public.raid_channels(id) on delete cascade,
  tag_id uuid not null references public.raid_tags(id) on delete cascade,
  primary key (channel_id, tag_id)
);

create index if not exists raid_channel_tags_tag_idx on public.raid_channel_tags(tag_id);

-- Same recount as before, plus the latest category. Runs on raid updates too,
-- so the category lookup that lands a moment after a raid is picked up.
create or replace function public.refresh_raid_channel_counts(p_channel_id uuid)
returns void
language sql
as $$
  update public.raid_channels c set
    times_raided_out = s.out_count,
    last_raided_out_at = s.out_last,
    times_raided_in = s.in_count,
    last_raided_in_at = s.in_last,
    last_category = coalesce(
      (select r.category from public.raids r
        where r.channel_id = p_channel_id and r.category is not null
        order by r.occurred_at desc limit 1),
      c.last_category
    ),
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

-- Fill last_category for channels raided before this migration.
update public.raid_channels c set last_category = (
  select r.category from public.raids r
  where r.channel_id = c.id and r.category is not null
  order by r.occurred_at desc limit 1
)
where c.last_category is null;

alter table public.raid_tags enable row level security;
alter table public.raid_channel_tags enable row level security;
