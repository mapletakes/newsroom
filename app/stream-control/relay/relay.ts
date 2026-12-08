// The relay's moving parts, kept out of the React component so the order of
// things (connect → report scenes → run commands → report results, retry on a
// drop) can be tested without a browser.

import {
  isMediaFileName,
  mediaFileName,
  mediaPlacement,
  parseStoredAddMediaArgs,
  type ControlSnapshot,
} from '@/lib/stream-control-shared';
import { StreamlabsClient, StreamlabsError } from '@/lib/streamlabs-client';
import type { MediaFolder } from './media-folder';

export type RelayPhase = 'idle' | 'connecting' | 'connected' | 'retrying' | 'error';
export type RelayLogEntry = { at: number; text: string; tone: 'ok' | 'bad' | 'info' };

type ClaimedCommand = { id: string; kind: string; args: Record<string, unknown>; actor_login: string };

export type RelayCallbacks = {
  onPhase: (phase: RelayPhase, error: string | null) => void;
  onSnapshot: (snapshot: ControlSnapshot) => void;
  /** Whether the last report to broadside got through. */
  onSync: (ok: boolean) => void;
  onLog: (entry: RelayLogEntry) => void;
};

export const RETRY_MS = 5000;
const SNAPSHOT_DEBOUNCE_MS = 250;

type Deps = {
  fetch: typeof fetch;
  createClient: (opts: { onChange: () => void; onClose: () => void }) => Pick<
    StreamlabsClient,
    'connect' | 'close' | 'readSnapshot' | 'switchScene' | 'setVisibility' | 'addMediaSource' | 'removeMediaSource'
  >;
  now: () => number;
  /** Where Broadside is served from. Media sources from before the media
   *  folder pointed at pages here, and can still be removed. */
  origin: string;
};

const defaultDeps = (): Deps => ({
  fetch: (...args) => fetch(...args),
  createClient: (opts) => new StreamlabsClient(opts),
  now: () => Date.now(),
  origin: typeof window === 'undefined' ? '' : window.location.origin,
});

export function createRelay(cb: RelayCallbacks, deps: Deps = defaultDeps()) {
  let client: ReturnType<Deps['createClient']> | null = null;
  let token = '';
  let wanted = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let latest: ControlSnapshot | null = null;
  let claiming = false;
  let claimAgain = false;
  let folder: MediaFolder | null = null;
  let syncRun: Promise<void> | null = null;
  let syncQueued = false;

  const log = (text: string, tone: RelayLogEntry['tone'] = 'info') => cb.onLog({ at: deps.now(), text, tone });

  const post = async (path: string, body?: unknown): Promise<Response | null> => {
    try {
      const r = await deps.fetch(`/api/stream-control/relay/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      cb.onSync(r.ok);
      return r;
    } catch {
      cb.onSync(false);
      return null;
    }
  };

  const reportState = (connected: boolean, snapshot?: ControlSnapshot) =>
    post('state', snapshot ? { connected, snapshot } : { connected });

  async function pushSnapshot() {
    if (!client) return;
    try {
      const snapshot = await client.readSnapshot();
      latest = snapshot;
      cb.onSnapshot(snapshot);
      await reportState(true, snapshot);
    } catch (err) {
      log(`Couldn't read scenes from Streamlabs: ${(err as Error).message}`, 'bad');
    }
  }

  function scheduleSnapshot() {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      void pushSnapshot();
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  const sceneName = (id: unknown) => latest?.scenes.find((s) => s.id === id)?.name || 'a scene';
  const itemName = (sceneId: unknown, itemId: unknown) =>
    latest?.scenes.find((s) => s.id === sceneId)?.items.find((i) => i.id === itemId)?.name || 'a source';

  // The four verbs. Anything else that ever reaches here is refused, not run.
  async function run(cmd: ClaimedCommand): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    if (!client) return { ok: false, error: 'Relay lost Streamlabs.' };
    const a = cmd.args;
    try {
      if (cmd.kind === 'switch_scene' && typeof a.sceneId === 'string') {
        await client.switchScene(a.sceneId);
        return { ok: true, text: `${cmd.actor_login} switched to ${sceneName(a.sceneId)}` };
      }
      if (
        cmd.kind === 'set_visibility' &&
        typeof a.sceneId === 'string' &&
        typeof a.itemId === 'string' &&
        typeof a.visible === 'boolean'
      ) {
        await client.setVisibility(a.sceneId, a.itemId, a.visible);
        return {
          ok: true,
          text: `${cmd.actor_login} ${a.visible ? 'showed' : 'hid'} ${itemName(a.sceneId, a.itemId)}`,
        };
      }
      if (cmd.kind === 'add_media') {
        const args = parseStoredAddMediaArgs(a);
        if (!args) return { ok: false, error: 'Unsupported command.' };
        if (!folder) return { ok: false, error: 'The relay has no media folder set up.' };
        // The file name comes from the upload's id and type, never from the
        // command's text, and Streamlabs is pointed only into the folder.
        const file = mediaFileName(args.mediaId, args.ext);
        if ((await folder.size(file)) === null) await syncMedia();
        if ((await folder.size(file)) === null) {
          return { ok: false, error: "That upload isn't in the media folder. Upload it again." };
        }
        const suffix = cmd.id.replace(/[^0-9a-f]/gi, '').slice(0, 4);
        await client.addMediaSource(args.sceneId, `${args.name} (${suffix})`, folder.path, {
          kind: args.kind,
          file,
          loop: args.loop,
          placement: mediaPlacement(args.position, args.width, args.height),
        });
        return { ok: true, text: `${cmd.actor_login} added ${args.name.slice(0, 80)} to ${sceneName(args.sceneId)}` };
      }
      if (cmd.kind === 'remove_media' && typeof a.sceneId === 'string' && typeof a.itemId === 'string') {
        const name = itemName(a.sceneId, a.itemId);
        await client.removeMediaSource(a.sceneId, a.itemId, {
          folder: folder?.path ?? null,
          legacyUrlPrefix: deps.origin ? `${deps.origin}/sc/` : 'https://invalid.invalid/',
        });
        return { ok: true, text: `${cmd.actor_login} removed ${name}` };
      }
      return { ok: false, error: 'Unsupported command.' };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  /** Picks up and runs whatever is queued. Safe to call as often as pings
   *  arrive: calls during a run fold into one more pass afterwards. */
  async function claim() {
    if (!client) return;
    if (claiming) {
      claimAgain = true;
      return;
    }
    claiming = true;
    try {
      do {
        claimAgain = false;
        const r = await post('claim');
        if (!r?.ok) break;
        const { commands } = (await r.json()) as { commands: ClaimedCommand[] };
        for (const cmd of commands) {
          const outcome = await run(cmd);
          if (outcome.ok) log(outcome.text, 'ok');
          else log(`${cmd.actor_login}'s request failed: ${outcome.error}`, 'bad');
          await post('result', outcome.ok ? { id: cmd.id, ok: true } : { id: cmd.id, ok: false, error: outcome.error });
        }
      } while (claimAgain && client);
    } finally {
      claiming = false;
    }
  }

  type MediaPlan = {
    files: string[];
    downloads: { id: string; name: string; file: string; bytes: number | null; url: string }[];
  };

  /** One pass: save anything still waiting in Broadside's storage into the
   *  folder (each confirmed, so the server deletes its copy), then remove
   *  saved uploads that were deleted from the library. */
  async function syncOnce() {
    const dir = folder;
    if (!dir) return;
    const r = await post('media');
    if (!r?.ok) return;
    const plan = (await r.json().catch(() => null)) as MediaPlan | null;
    if (!plan || !Array.isArray(plan.files) || !Array.isArray(plan.downloads)) return;

    for (const d of plan.downloads) {
      if (!isMediaFileName(d.file) || typeof d.url !== 'string') continue;
      try {
        let bytes = await dir.size(d.file);
        if (bytes === null || bytes !== d.bytes) bytes = await dir.download(d.file, d.url);
        const done = await post(`media/${d.id}/delivered`, { bytes });
        if (done?.ok) log(`Saved ${String(d.name).slice(0, 80)} to the media folder.`, 'ok');
        else log(`Saved ${String(d.name).slice(0, 80)}, but Broadside didn't accept it. Retrying later.`, 'bad');
      } catch (err) {
        log(`Couldn't save ${String(d.name).slice(0, 80)} to the media folder: ${(err as Error).message}`, 'bad');
      }
    }

    // Only ever files named like an upload, so nothing else in the folder is
    // touched. A file Streamlabs is still playing can't be removed yet; it's
    // tried again on the next pass.
    const keep = new Set(plan.files);
    const present = await dir.list().catch(() => [] as string[]);
    for (const name of present) {
      if (isMediaFileName(name) && !keep.has(name)) await dir.remove(name).catch(() => null);
    }
  }

  /** Brings the folder up to date. Calls during a pass fold into one more
   *  pass, and everyone waiting gets the end of it. */
  function syncMedia(): Promise<void> {
    if (syncRun) {
      syncQueued = true;
      return syncRun;
    }
    syncRun = (async () => {
      do {
        syncQueued = false;
        await syncOnce();
      } while (syncQueued && folder);
    })().finally(() => {
      syncRun = null;
    });
    return syncRun;
  }

  function scheduleRetry() {
    if (retryTimer || !wanted) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (wanted) void open(true);
    }, RETRY_MS);
  }

  async function open(isRetry: boolean) {
    cb.onPhase(isRetry ? 'retrying' : 'connecting', null);
    const next = deps.createClient({
      onChange: scheduleSnapshot,
      onClose: () => {
        if (client !== next) return;
        client = null;
        log('Lost the connection to Streamlabs. Retrying…', 'bad');
        cb.onPhase('retrying', null);
        void reportState(false);
        scheduleRetry();
      },
    });
    try {
      await next.connect(token);
    } catch (err) {
      const e = err as StreamlabsError;
      if (!wanted) return;
      if (e.code === 'auth') {
        // Same token, same answer: wait for the streamer to paste a new one.
        wanted = false;
        cb.onPhase('error', e.message);
      } else {
        cb.onPhase(isRetry ? 'retrying' : 'error', e.message);
        scheduleRetry();
      }
      if (!isRetry) void reportState(false);
      return;
    }
    if (!wanted) {
      next.close();
      return;
    }
    client = next;
    cb.onPhase('connected', null);
    log('Connected to Streamlabs.', 'ok');
    await pushSnapshot();
    await claim();
  }

  /** Disconnect. `report` tells broadside Streamlabs is no longer reachable. */
  function stop(report = true) {
    wanted = false;
    if (retryTimer) clearTimeout(retryTimer);
    if (snapshotTimer) clearTimeout(snapshotTimer);
    retryTimer = snapshotTimer = null;
    const had = client;
    client = null;
    had?.close();
    cb.onPhase('idle', null);
    if (report && had) void reportState(false);
  }

  return {
    /** Connect with this token, retrying on drops until stop(). */
    start(newToken: string) {
      stop(false);
      token = newToken;
      wanted = true;
      void open(false);
    },
    stop,
    claim,
    syncMedia,
    /** The media folder to save uploads into, or null while there's none
     *  (not set up, or the browser's permission lapsed). */
    setFolder(next: MediaFolder | null) {
      folder = next;
      if (next) void syncMedia();
    },
    /** The periodic check-in that keeps the relay counted as online. */
    heartbeat() {
      return reportState(client !== null);
    },
    get connected() {
      return client !== null;
    },
  };
}

export type Relay = ReturnType<typeof createRelay>;
