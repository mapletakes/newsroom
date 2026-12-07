import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ControlSnapshot } from '@/lib/stream-control-shared';
import { MediaLibrary } from './MediaLibrary';

const snapshot: ControlSnapshot = {
  activeSceneId: 'live',
  scenes: [
    { id: 'live', name: 'Live Scene', items: [] },
    { id: 'brb', name: 'BRB', items: [] },
  ],
};
const mediaId = '77777777-7777-4777-8777-777777777777';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          media: [{ id: mediaId, name: 'Fog', kind: 'video', bytes: 3 * 1024 * 1024, uploadedBy: 'moda', createdAt: '2026-12-07T00:00:00Z' }],
        }),
      ),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderLibrary = (onCommand = vi.fn(), usable = true) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MediaLibrary snapshot={snapshot} usable={usable} busy={false} onCommand={onCommand} />
    </QueryClientProvider>,
  );
  return onCommand;
};

describe('MediaLibrary', () => {
  it('adds media to the live scene by default, with the chosen spot and looping', async () => {
    const onCommand = renderLibrary();
    expect(await screen.findByText('Fog')).toBeInTheDocument();
    expect(screen.getByText(/3\.0 MB · by moda/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Position for Fog'), { target: { value: 'bottom-right' } });
    fireEvent.click(screen.getByLabelText('Loop'));
    fireEvent.click(screen.getByRole('button', { name: 'Add to scene' }));
    expect(onCommand).toHaveBeenCalledWith({
      kind: 'add_media',
      args: { sceneId: 'live', mediaId, position: 'bottom-right', loop: true },
    });
  });

  it('turns adding off while the relay is down', async () => {
    renderLibrary(vi.fn(), false);
    expect(await screen.findByRole('button', { name: 'Add to scene' })).toBeDisabled();
  });

  it('refuses a file over 50 MB before uploading anything', async () => {
    renderLibrary();
    const big = new File(['x'], 'huge.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: 51 * 1024 * 1024 });
    fireEvent.change(await screen.findByLabelText('File'), { target: { files: [big] } });
    expect(screen.getByRole('alert')).toHaveTextContent('over 50 MB');
    expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled();
  });
});
