-- Stream control: media. People with stream control upload an image or video
-- (up to 50 MB), then add it to a scene. The relay adds it to Streamlabs as a
-- browser source pointing at /sc/<id>, a Broadside page that plays just that
-- upload, with its audio sent through Streamlabs so chat hears it. The relay
-- builds that URL itself from the media id and key, so nobody can put an
-- arbitrary web page on stream, and it only ever removes browser sources
-- pointing at that page.

create table if not exists public.stream_control_media (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.streams(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  kind text not null check (kind in ('image', 'video')),
  mime text not null,
  bytes bigint check (bytes is null or bytes <= 52428800),
  storage_path text not null,
  -- Part of the /sc/<id>?k=<key> URL the browser source loads. That page needs
  -- no sign-in (Streamlabs has none), so the key is what keeps it private.
  access_key text not null check (char_length(access_key) >= 32),
  -- 'pending' until the browser's upload to Storage is confirmed.
  status text not null default 'pending' check (status in ('pending', 'ready')),
  uploaded_by_account_id text not null,
  uploaded_by_login text not null,
  created_at timestamptz not null default now()
);

create index if not exists stream_control_media_stream_idx on public.stream_control_media(stream_id, created_at desc);

alter table public.stream_control_media enable row level security;

-- Private bucket. Storage itself enforces the 50 MB cap and the file types,
-- so a signed upload URL can't be used to store anything else.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'stream-control-media',
  'stream-control-media',
  false,
  52428800,
  array['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm']
)
on conflict (id) do update
  set file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Two more relay actions: add a media source, remove one the relay added.
alter table public.stream_control_commands drop constraint if exists stream_control_commands_kind_check;
alter table public.stream_control_commands add constraint stream_control_commands_kind_check
  check (kind in ('switch_scene', 'set_visibility', 'add_media', 'remove_media'));
