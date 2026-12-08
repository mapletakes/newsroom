-- Stream control media lives on the streamer's PC. Uploads still go to the
-- private Storage bucket first (mods upload from anywhere), but only until the
-- relay saves the file into the media folder the streamer picked: the relay
-- then reports it delivered, and the server deletes the Storage copy. Sources
-- in Streamlabs play the local file, so nothing is streamed from Broadside.
--
-- delivered_at is null while the file is still in Storage waiting for the
-- relay; set once the relay has it and the Storage copy is gone.
alter table public.stream_control_media add column if not exists delivered_at timestamptz;
