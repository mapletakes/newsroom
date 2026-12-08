// The relay's media folder: a folder on the streaming PC that uploads are
// saved into, so Streamlabs plays them as local files. Uses the browser's File
// System Access API (Chrome and Edge), which needs the streamer to pick the
// folder once and allow access. The browser never reveals a folder's full
// path, which Streamlabs needs, so the streamer types it as well; its last
// part has to match the picked folder's name.

/** What the relay needs from the folder. Kept small so it can be faked. */
export type MediaFolder = {
  /** Full path, as Streamlabs will open it, e.g. D:\Stream\Broadside media. */
  path: string;
  /** A file's size, or null if it isn't there. */
  size(name: string): Promise<number | null>;
  /** Downloads `url` into the folder as `name`; returns the bytes saved. The
   *  file only appears once it's complete. */
  download(name: string, url: string): Promise<number>;
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
};

export type FolderAccess = 'granted' | 'prompt' | 'denied';

// The parts of the API this file uses, missing from TypeScript's DOM types.
type PermissionedHandle = FileSystemDirectoryHandle & {
  queryPermission(opts: { mode: 'readwrite' }): Promise<FolderAccess>;
  requestPermission(opts: { mode: 'readwrite' }): Promise<FolderAccess>;
  values(): AsyncIterable<FileSystemHandle>;
};
type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
};

export const folderAccessSupported = () =>
  typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** The last part of a Windows path. */
const lastPart = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

/** Why a typed path can't be the picked folder, or null if it can. */
export function folderPathProblem(path: string, folderName: string): string | null {
  const p = path.trim();
  if (!/^[a-zA-Z]:[\\/]/.test(p) && !p.startsWith('\\\\')) {
    return 'Type the full path, starting with the drive, like D:\\Stream\\Broadside media.';
  }
  if (lastPart(p).toLowerCase() !== folderName.toLowerCase()) {
    return `That path ends in "${lastPart(p)}", but the folder you picked is "${folderName}".`;
  }
  return null;
}

// The picked folder's handle is kept in IndexedDB (handles can't go in
// localStorage), per stream.
const DB = 'broadside-relay';
const STORE = 'media-folder';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const conn = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(conn.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally {
    conn.close();
  }
}

export type SavedFolder = { handle: FileSystemDirectoryHandle; path: string };

export async function loadSavedFolder(streamId: string): Promise<SavedFolder | null> {
  if (!folderAccessSupported()) return null;
  const saved = await idb<SavedFolder | undefined>('readonly', (s) => s.get(streamId)).catch(() => undefined);
  return saved?.handle && typeof saved.path === 'string' ? saved : null;
}

export const saveFolder = (streamId: string, folder: SavedFolder) =>
  idb<unknown>('readwrite', (s) => s.put(folder, streamId));

export const forgetFolder = (streamId: string) => idb<unknown>('readwrite', (s) => s.delete(streamId));

export async function pickFolder(): Promise<FileSystemDirectoryHandle> {
  return (window as PickerWindow).showDirectoryPicker!({ id: 'broadside-media', mode: 'readwrite' });
}

/** Whether the page may write to the folder. With `ask`, asks the streamer,
 *  which the browser only allows from a click. */
export async function folderAccess(handle: FileSystemDirectoryHandle, ask = false): Promise<FolderAccess> {
  const h = handle as PermissionedHandle;
  const now = await h.queryPermission({ mode: 'readwrite' });
  if (now === 'granted' || !ask) return now;
  return h.requestPermission({ mode: 'readwrite' });
}

export function mediaFolder({ handle, path }: SavedFolder): MediaFolder {
  const dir = handle as PermissionedHandle;
  return {
    path,
    async size(name) {
      try {
        return (await (await dir.getFileHandle(name)).getFile()).size;
      } catch {
        return null;
      }
    },
    async download(name, url) {
      const r = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer' });
      if (!r.ok || !r.body) throw new Error(`download failed (${r.status})`);
      const file = await dir.getFileHandle(name, { create: true });
      // Writes go to a temporary file the browser swaps in on close, so a
      // cut-off download never leaves half a file under the real name.
      await r.body.pipeTo(await file.createWritable());
      return (await file.getFile()).size;
    },
    async list() {
      const names: string[] = [];
      for await (const entry of dir.values()) if (entry.kind === 'file') names.push(entry.name);
      return names;
    },
    async remove(name) {
      await dir.removeEntry(name);
    },
  };
}
