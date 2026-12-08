-- Allow .mov (video/quicktime) uploads to stream control media. The relay
-- plays videos in a native media source, which handles QuickTime files.
update storage.buckets
set allowed_mime_types = array[
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'
]
where id = 'stream-control-media';
