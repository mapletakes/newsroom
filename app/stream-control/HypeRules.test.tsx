import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ControlSnapshot, RulesView } from '@/lib/stream-control-shared';
import { HypeRules } from './HypeRules';

const snapshot: ControlSnapshot = {
  activeSceneId: 'live',
  scenes: [
    {
      id: 'live',
      name: 'Live Scene',
      items: [
        { id: 'fog', name: 'Fog', type: 'item', visible: false, parentId: null },
        { id: 'grp', name: 'Overlays', type: 'folder', visible: true, parentId: null },
      ],
    },
    { id: 'thanks', name: 'Thanks', items: [] },
  ],
};

let view: RulesView;
let requests: { url: string; method: string; body: unknown }[];

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') return new Response(JSON.stringify(view));
      requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response('{}', { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderRules = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <HypeRules snapshot={snapshot} />
    </QueryClientProvider>,
  );

describe('HypeRules', () => {
  it('shows the streamer a count of mod surprises and lets them pause them', async () => {
    view = {
      rules: [],
      hidden: { count: 2, enabledCount: 2, authors: ['moda', 'modb'] },
      paused: false,
      hypeStatus: 'active',
      role: 'streamer',
    };
    renderRules();
    expect(await screen.findByText(/by moda, modb/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pause mod surprises' }));
    await waitFor(() => expect(requests).toEqual([{ url: '/api/stream-control/rules', method: 'PATCH', body: { paused: true } }]));
  });

  it('writes a rule that shows a source at a level', async () => {
    view = { rules: [], hidden: null, paused: false, hypeStatus: 'active', role: 'mod' };
    renderRules();
    fireEvent.change(await screen.findByLabelText('Level'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Scene'), { target: { value: 'live' } });
    // Folders can't be shown or hidden, so they aren't offered.
    expect(screen.queryByRole('option', { name: 'Overlays' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'fog' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() =>
      expect(requests[0]).toEqual({
        url: '/api/stream-control/rules',
        method: 'POST',
        body: {
          trigger: 'level',
          level: 10,
          command: { kind: 'set_visibility', args: { sceneId: 'live', itemId: 'fog', visible: true } },
          note: null,
        },
      }),
    );
  });

  it('lets a mod change mod rules but only read the streamer’s', async () => {
    const base = {
      trigger: 'level' as const,
      level: 5,
      command: { kind: 'switch_scene' as const, args: { sceneId: 'thanks' } },
      targetName: 'Thanks',
      note: null,
      enabled: true,
      updatedAt: '2026-12-07T00:00:00Z',
    };
    view = {
      rules: [
        { ...base, id: 'r1', authorRole: 'streamer', createdBy: 'streamer' },
        { ...base, id: 'r2', authorRole: 'mod', createdBy: 'moda', trigger: 'end', level: null },
      ],
      hidden: null,
      paused: true,
      hypeStatus: 'active',
      role: 'mod',
    };
    renderRules();
    expect(await screen.findByText("streamer's rule")).toBeInTheDocument();
    expect(screen.getByText(/paused mod rules/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Test now' })).toHaveLength(1);
  });
});
