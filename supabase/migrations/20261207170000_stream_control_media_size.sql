-- Stream control media: the upload's pixel size, measured in the uploader's
-- browser. Videos play in Streamlabs as a native media source, which can't be
-- laid out with CSS like the image page, so the relay sizes and places it
-- with a transform worked out from these. Null when the browser couldn't
-- read them; the relay then assumes 1920×1080.
alter table public.stream_control_media add column if not exists width int check (width is null or width between 1 and 16384);
alter table public.stream_control_media add column if not exists height int check (height is null or height between 1 and 16384);
