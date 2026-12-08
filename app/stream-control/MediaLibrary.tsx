'use client';

// The channel's media on the control panel: upload an image or video, then
// add it to a scene. The relay saves each upload into the streamer's media
// folder and adds it to Streamlabs as a source playing that file.

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_NAME_LENGTH,
  MEDIA_POSITIONS,
  MEDIA_POSITION_LABEL,
  MEDIA_TYPES,
  mediaMimeOf,
  type ControlMedia,
  type ControlSnapshot,
  type MediaPosition,
  type PanelCommand,
} from '@/lib/stream-control-shared';

const ERRORS: Record<string, string> = {
  'too-large': 'That file is over 50 MB.',
  'unsupported-type': 'Only PNG, JPEG, GIF, WebP, MP4, WebM and MOV files can be uploaded.',
  'too-many-media': 'This channel has as many uploads as it can hold. Delete one first.',
  'missing-name': 'Give it a name.',
  'upload-missing': "The upload didn't finish. Try again.",
  'upload-rejected': "That file wasn't accepted. Check its size and type.",
  'rate-limited': 'Slow down a little. Try again in a few seconds.',
  forbidden: "You don't have permission for that.",
};

async function api(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(ERRORS[json.error] || json.error || `Request failed (${r.status})`);
  return json;
}

async function fetchMedia(): Promise<ControlMedia[]> {
  const r = await fetch('/api/stream-control/media', { cache: 'no-store' });
  if (!r.ok) throw new Error(`Couldn't load media (${r.status})`);
  return (await r.json()).media;
}

/** Sends the file straight to Storage with the signed URL, reporting progress.
 *  The same request supabase-js's uploadToSignedUrl makes. */
function putFile(url: string, file: File, onProgress: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (anon) {
      xhr.setRequestHeader('apikey', anon);
      xhr.setRequestHeader('Authorization', `Bearer ${anon}`);
    }
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'));
    const body = new FormData();
    body.append('cacheControl', '3600');
    body.append('', file);
    xhr.send(body);
  });
}

/** The file's pixel size, read locally before upload so a video can be
 *  placed in its spot. Null if this browser can't read it (an HEVC video in a
 *  browser without HEVC, say); the relay then assumes 1920×1080. */
function measure(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const done = (size: { width: number; height: number } | null) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(size && size.width > 0 && size.height > 0 ? size : null);
    };
    const timer = setTimeout(() => done(null), 5000);
    if (file.type.startsWith('video/')) {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.onloadedmetadata = () => done({ width: v.videoWidth, height: v.videoHeight });
      v.onerror = () => done(null);
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => done(null);
      img.src = url;
    }
  });
}

const formatSize = (bytes: number | null) =>
  bytes === null ? '' : bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

export function MediaLibrary({
  snapshot,
  usable,
  onCommand,
  busy,
}: {
  snapshot: ControlSnapshot | null;
  /** The relay is up and connected to Streamlabs. */
  usable: boolean;
  onCommand: (command: PanelCommand) => void;
  busy: boolean;
}) {
  const queryClient = useQueryClient();
  const key = queryKeys.streamControlMedia();
  const { data: media, error: loadError } = useQuery({ queryKey: key, queryFn: fetchMedia });

  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Pick a file first.');
      const mime = mediaMimeOf(file);
      if (!mime) throw new Error(ERRORS['unsupported-type']);
      const size = await measure(file);
      const started = await api('/api/stream-control/media', 'POST', {
        name: name.trim() || file.name.replace(/\.[^.]+$/, ''),
        mime,
        bytes: file.size,
        ...(size ?? {}),
      });
      setProgress(0);
      // Storage checks the type the file is sent with, so send the one worked
      // out above even when the browser didn't know it.
      const typed = file.type === mime ? file : new File([file], file.name, { type: mime });
      await putFile(String(started.uploadUrl), typed, setProgress);
      await api(`/api/stream-control/media/${started.id}/ready`, 'POST');
    },
    onMutate: () => setError(null),
    onError: (e: Error) => setError(e.message),
    onSuccess: () => {
      setFile(null);
      setName('');
      if (fileInput.current) fileInput.current.value = '';
    },
    onSettled: () => {
      setProgress(null);
      queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/stream-control/media/${id}`, 'DELETE'),
    onMutate: () => setError(null),
    onError: (e: Error) => setError(e.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const pick = (f: File | null) => {
    setError(null);
    if (f && !mediaMimeOf(f)) {
      setError(ERRORS['unsupported-type']);
      f = null;
    } else if (f && f.size > MAX_MEDIA_BYTES) {
      setError(ERRORS['too-large']);
      f = null;
    }
    setFile(f);
    if (!f && fileInput.current) fileInput.current.value = '';
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink/70 leading-relaxed max-w-prose">
        Upload an image or video (up to 50 MB) and add it to a scene. The relay saves uploads to a folder on
        the streamer&apos;s PC first. It&apos;s added hidden, so show it from the scene&apos;s sources when you want
        it on stream. Videos play with sound through the Streamlabs mixer, start over each time they&apos;re
        shown, and are silent while hidden. Positions assume a 1920×1080 canvas.
      </p>

      <fieldset className="border-2 border-ink/20 p-3 space-y-3">
        <legend className="font-mono text-xs uppercase tracking-widest text-ink/60 px-1">Upload</legend>
        <input
          ref={fileInput}
          type="file"
          aria-label="File"
          accept={[...Object.keys(MEDIA_TYPES), '.mov'].join(',')}
          onChange={(e) => pick(e.target.files?.[0] ?? null)}
          className="text-sm"
        />
        <Input
          aria-label="Name"
          placeholder={file ? file.name.replace(/\.[^.]+$/, '') : 'Name'}
          maxLength={MAX_MEDIA_NAME_LENGTH}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!file || upload.isPending} onClick={() => upload.mutate()}>
            {upload.isPending ? 'Uploading…' : 'Upload'}
          </Button>
          {progress !== null && (
            <span className="font-mono text-xs text-ink/60" role="status">
              {Math.round(progress * 100)}%
            </span>
          )}
        </div>
      </fieldset>

      {error && (
        <p className="border-2 border-rust text-rust p-3 text-sm" role="alert">
          {error}
        </p>
      )}

      {loadError ? (
        <p className="text-sm text-rust">{(loadError as Error).message}</p>
      ) : !media ? (
        <p className="text-sm text-ink/50">Loading…</p>
      ) : media.length === 0 ? (
        <p className="text-sm text-ink/50">Nothing uploaded yet.</p>
      ) : (
        <ul className="divide-y divide-ink/10 border-y border-ink/10">
          {media.map((m) => (
            <MediaRow
              key={m.id}
              media={m}
              snapshot={snapshot}
              canAdd={usable && !busy}
              onAdd={(sceneId, position, loop) =>
                onCommand({ kind: 'add_media', args: { sceneId, mediaId: m.id, position, loop } })
              }
              onDelete={() => {
                if (confirm(`Delete ${m.name}? It's removed from the streamer's PC too, and any source playing it goes blank.`))
                  remove.mutate(m.id);
              }}
              deleting={remove.isPending}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function MediaRow({
  media,
  snapshot,
  canAdd,
  onAdd,
  onDelete,
  deleting,
}: {
  media: ControlMedia;
  snapshot: ControlSnapshot | null;
  canAdd: boolean;
  onAdd: (sceneId: string, position: MediaPosition, loop: boolean) => void;
  onDelete: () => void;
  deleting: boolean;
}) {
  const [sceneId, setSceneId] = useState('');
  const [position, setPosition] = useState<MediaPosition>('center');
  const [loop, setLoop] = useState(false);
  const scenes = snapshot?.scenes ?? [];
  const chosen = sceneId || snapshot?.activeSceneId || '';
  const select = 'border-2 border-ink/30 bg-paper px-2 py-1 text-sm';

  return (
    <li className="py-3 space-y-2">
      <div className="flex items-baseline gap-3 flex-wrap">
        <span className="font-medium">{media.name}</span>
        <span className="font-mono text-[10px] uppercase tracking-widest text-ink/50">
          {media.kind} · {formatSize(media.bytes)} · by {media.uploadedBy}
          {!media.onPc && ' · waiting for the relay'}
        </span>
        <Button size="xs" variant="ghost" className="ml-auto" disabled={deleting} onClick={onDelete}>
          Delete
        </Button>
      </div>
      <div className="flex items-center gap-2 flex-wrap text-sm">
        <select aria-label={`Scene for ${media.name}`} className={select} value={chosen} onChange={(e) => setSceneId(e.target.value)}>
          {scenes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name || 'Untitled scene'}
              {s.id === snapshot?.activeSceneId ? ' (live)' : ''}
            </option>
          ))}
        </select>
        <select
          aria-label={`Position for ${media.name}`}
          className={select}
          value={position}
          onChange={(e) => setPosition(e.target.value as MediaPosition)}
        >
          {MEDIA_POSITIONS.map((p) => (
            <option key={p} value={p}>
              {MEDIA_POSITION_LABEL[p]}
            </option>
          ))}
        </select>
        {media.kind === 'video' && (
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
            Loop
          </label>
        )}
        <Button size="xs" disabled={!canAdd || !chosen} onClick={() => onAdd(chosen, position, loop)}>
          Add to scene
        </Button>
      </div>
    </li>
  );
}
