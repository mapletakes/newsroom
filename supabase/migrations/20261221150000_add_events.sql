-- Events: a stream can set up several counters ahead of time and run more than
-- one at once, each with its own channels, goals, overlay links and design.
-- Existing subathons stay as they are, links included, and become events. The
-- tables keep their subathon_ names.

drop index if exists public.subathon_events_open_idx;

-- The overlay design moves from the stream to each event. Null still follows
-- the main overlay's theme. streams.subathon_design stays so the previous
-- version of the site keeps working until this one is deployed; nothing reads
-- it after that.
alter table public.subathon_events add column if not exists design jsonb;

update public.subathon_events e
  set design = s.subathon_design
  from public.streams s
  where s.id = e.stream_id and e.design is null and s.subathon_design is not null;

-- Every event's total in one go, for the events list.
create or replace function public.subathon_stream_totals(p_stream_id uuid)
returns table (event_id uuid, total bigint)
language sql
stable
set search_path = ''
as $$
  select e.id, coalesce((select sum(t.total) from public.subathon_totals(e.id) t), 0)::bigint
  from public.subathon_events e
  where e.stream_id = p_stream_id;
$$;

revoke execute on function public.subathon_stream_totals(uuid) from public, anon, authenticated;
grant execute on function public.subathon_stream_totals(uuid) to service_role;
