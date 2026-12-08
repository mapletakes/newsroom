'use client';

// The relay page's media folder: pick a folder on this PC, type its full path
// for Streamlabs, and allow access again when the browser asks.

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  folderAccess,
  folderAccessSupported,
  folderPathProblem,
  forgetFolder,
  loadSavedFolder,
  mediaFolder,
  pickFolder,
  saveFolder,
  type MediaFolder,
  type SavedFolder,
} from './media-folder';

type State =
  | { step: 'loading' }
  | { step: 'unsupported' }
  | { step: 'none' }
  | { step: 'picked'; handle: FileSystemDirectoryHandle }
  | { step: 'needs-access'; saved: SavedFolder }
  | { step: 'ready'; saved: SavedFolder };

export function MediaFolderSetup({
  streamId,
  onFolder,
}: {
  streamId: string;
  onFolder: (folder: MediaFolder | null) => void;
}) {
  const [state, setState] = useState<State>({ step: 'loading' });
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!folderAccessSupported()) return setState({ step: 'unsupported' });
      const saved = await loadSavedFolder(streamId);
      if (cancelled) return;
      if (!saved) return setState({ step: 'none' });
      const access = await folderAccess(saved.handle).catch(() => 'denied' as const);
      if (cancelled) return;
      if (access === 'granted') {
        setState({ step: 'ready', saved });
        onFolder(mediaFolder(saved));
      } else {
        setState({ step: 'needs-access', saved });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [streamId, onFolder]);

  const choose = async () => {
    setError(null);
    try {
      const handle = await pickFolder();
      setState({ step: 'picked', handle });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
  };

  const save = async () => {
    if (state.step !== 'picked') return;
    const problem = folderPathProblem(path, state.handle.name);
    if (problem) return setError(problem);
    const saved = { handle: state.handle, path: path.trim().replace(/[\\/]+$/, '') };
    await saveFolder(streamId, saved);
    setError(null);
    setState({ step: 'ready', saved });
    onFolder(mediaFolder(saved));
  };

  const allow = async () => {
    if (state.step !== 'needs-access') return;
    const access = await folderAccess(state.saved.handle, true).catch(() => 'denied' as const);
    if (access === 'granted') {
      setError(null);
      setState({ step: 'ready', saved: state.saved });
      onFolder(mediaFolder(state.saved));
    } else {
      setError('Access was not allowed. Choose the folder again if it moved.');
    }
  };

  const forget = async () => {
    await forgetFolder(streamId).catch(() => null);
    onFolder(null);
    setPath('');
    setState({ step: 'none' });
  };

  return (
    <section className="border-2 border-ink/30 p-4 space-y-3">
      <h2 className="font-mono text-xs uppercase tracking-widest text-ink/60">Media folder</h2>
      <p className="text-sm text-ink/70 leading-relaxed max-w-prose">
        Media your mods upload is saved into this folder on this PC and played from there by Streamlabs. Once
        a file is saved here, Broadside deletes its own copy, so keep the folder: if it&apos;s lost, uploads have
        to be made again. Use an empty folder just for this.
      </p>

      {state.step === 'loading' && <p className="text-sm text-ink/50">Checking…</p>}

      {state.step === 'unsupported' && (
        <p className="text-sm text-rust">
          This browser can&apos;t save files into a folder. Open the relay in Chrome or Edge to use media.
        </p>
      )}

      {state.step === 'none' && <Button onClick={choose}>Choose folder</Button>}

      {state.step === 'picked' && (
        <div className="space-y-2">
          <p className="text-sm">
            Picked <strong>{state.handle.name}</strong>. Your browser doesn&apos;t tell Broadside where it is, and
            Streamlabs needs that, so type its full path (in File Explorer, click the address bar to copy it).
          </p>
          <Input
            aria-label="Folder path"
            spellCheck={false}
            placeholder={`D:\\Stream\\${state.handle.name}`}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
          />
          <div className="flex gap-2">
            <Button onClick={() => void save()} disabled={!path.trim()}>
              Use this folder
            </Button>
            <Button variant="ghost" onClick={() => setState({ step: 'none' })}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {state.step === 'needs-access' && (
        <div className="space-y-2">
          <p className="text-sm">
            The browser needs your OK to use <strong>{state.saved.path}</strong> again. Until then, new media
            can&apos;t be added.
          </p>
          <div className="flex gap-2">
            <Button onClick={() => void allow()}>Allow access</Button>
            <Button variant="ghost" onClick={() => void forget()}>
              Use a different folder
            </Button>
          </div>
        </div>
      )}

      {state.step === 'ready' && (
        <div className="flex items-baseline gap-3 flex-wrap">
          <p className="text-sm">
            Saving to <strong className="font-mono">{state.saved.path}</strong>
          </p>
          <Button size="xs" variant="ghost" onClick={() => void forget()}>
            Change folder
          </Button>
        </div>
      )}

      {error && (
        <p className="text-sm text-rust" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
