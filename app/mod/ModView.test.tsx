// Covers the two additions the mod-view review flagged as missing relative
// to the deck: an Undo toast on approve/reject (including the swipe path's
// only safety net against a mis-swipe), and keyboard triage (j/k to move the
// highlight, a/r to act on it). Unlike the deck's Undo (a delayed write that
// can be silently cancelled — see DeckView.test.tsx), this Undo is a second,
// immediate write back to 'pending': mod triage is shared and realtime-synced
// across every mod working the queue, so pretending an action hasn't
// happened yet would be actively wrong here. Real timers aren't needed as a
// result — there's no setTimeout in this path to race against.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { queryKeys } from '@/lib/query-keys';
import { ModView } from './ModView';

function makeSub(
  id: string,
  title: string,
  status: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    url: `https://example.com/${id}`,
    kind: 'article',
    status,
    title,
    thumbnail_url: null,
    publisher: 'Example',
    author: null,
    duration_seconds: null,
    published_at: null,
    description: null,
    summary: null,
    credibility_tag: null,
    topics: [],
    dmca_risk: null,
    content_warning: null,
    related_coverage: null,
    archive_url: null,
    mod_notes: null,
    prep_note: null,
    trigger_warning: null,
    segment_id: null,
    position: null,
    submitter_login: 'some_viewer',
    submitter_is_sub: false,
    submitter_is_mod: false,
    submitter_is_vip: false,
    created_at: '2026-07-08T00:00:00.000Z',
    // Only set when a mod (not the streamer) approved this — see
    // supabase/migrations/…_add_submission_approver.sql.
    approved_by_login: null,
    approved_by_display_name: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

/** Mutable in-memory backend, filtered by ?status= like the real API. */
function installMockBackend(
  initial: ReturnType<typeof makeSub>[],
  segments: { id: string; name: string }[] = [],
) {
  const state = new Map(initial.map((s) => [s.id, { ...s }]));
  const patches: { id: string; status?: string; segment_id?: string | null }[] = [];

  const counts = () => {
    const c = { pending: 0, approved: 0, played: 0, rejected: 0, total: 0 };
    for (const item of state.values()) {
      c[item.status as 'pending' | 'approved' | 'played' | 'rejected']++;
      c.total++;
    }
    return c;
  };

  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url.startsWith('/api/queue') && method === 'GET') {
        const status = new URL(url, 'http://localhost').searchParams.get('status');
        const submissions = [...state.values()].filter((s) => !status || s.status === status);
        return jsonResponse({ submissions, nowPlaying: null, counts: counts() });
      }
      if (url === '/api/queue' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body || '{}'));
        const item = state.get(body.id);
        const patch: { id: string; status?: string; segment_id?: string | null } = { id: body.id };
        if (item && typeof body.status === 'string') {
          item.status = body.status;
          patch.status = body.status;
        }
        if (item && 'segment_id' in body) {
          item.segment_id = body.segment_id;
          patch.segment_id = body.segment_id;
        }
        patches.push(patch);
        return jsonResponse({ submission: item ?? {} });
      }
      if (url.startsWith('/api/segments') && method === 'GET') {
        return jsonResponse({ segments, ungroupedPosition: 0 });
      }
      if (url.startsWith('/api/archive')) return jsonResponse({ ok: true });
      return jsonResponse({});
    }),
  );

  return { state, patches };
}

function renderModView(overrides: { isMod?: boolean; canCurate?: boolean; client?: QueryClient } = {}) {
  const client = overrides.client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ModView
          channel="somechannel"
          displayName="Some Mod"
          streamDisplayName="Some Streamer"
          submitCommand={null}
          streamId="mock-stream"
          isMod={overrides.isMod ?? true}
          canCurate={overrides.canCurate ?? false}
        />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.unstubAllGlobals();
});

describe('ModView — undo on approve/reject', () => {
  it('approving removes the item and offers Undo, which writes it back to pending', async () => {
    const backend = installMockBackend([makeSub('a', 'Item A', 'pending')]);
    const user = userEvent.setup();
    renderModView();

    await screen.findByText('Item A');
    await user.click(screen.getByRole('button', { name: /^approve$/i }));

    await waitFor(() => expect(screen.queryByText('Item A')).not.toBeInTheDocument());
    expect(backend.patches).toContainEqual({ id: 'a', status: 'approved' });

    await user.click(await screen.findByRole('button', { name: /undo/i }));

    await waitFor(() => expect(backend.patches).toContainEqual({ id: 'a', status: 'pending' }));
    expect(await screen.findByText('Item A')).toBeInTheDocument();
  });

  it('rejecting (the swipe path\'s only safety net) also offers Undo', async () => {
    const backend = installMockBackend([makeSub('a', 'Item A', 'pending')]);
    const user = userEvent.setup();
    renderModView();

    await screen.findByText('Item A');
    await user.click(screen.getByRole('button', { name: /^reject$/i }));

    await waitFor(() => expect(backend.patches).toContainEqual({ id: 'a', status: 'rejected' }));
    expect(screen.queryByText('Item A')).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: /undo/i }));

    await waitFor(() => expect(backend.patches).toContainEqual({ id: 'a', status: 'pending' }));
    expect(await screen.findByText('Item A')).toBeInTheDocument();
  });
});

describe('ModView — keyboard triage', () => {
  it('approves the first item on "a" with no navigation needed', async () => {
    const backend = installMockBackend([makeSub('a', 'Item A', 'pending')]);
    renderModView();

    await screen.findByText('Item A');
    await userEvent.keyboard('a');

    await waitFor(() => expect(backend.patches).toContainEqual({ id: 'a', status: 'approved' }));
  });

  // Archiving costs storage, so it only happens from an archive button —
  // approving used to fire one off automatically.
  it('does not archive an item when approving it', async () => {
    const backend = installMockBackend([makeSub('a', 'Item A', 'pending')]);
    renderModView();

    await screen.findByText('Item A');
    await userEvent.keyboard('a');
    await waitFor(() => expect(backend.patches).toContainEqual({ id: 'a', status: 'approved' }));

    const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(urls.some((u) => u.startsWith('/api/archive'))).toBe(false);
  });

  it('moves the highlight with j/k before acting on the newly-highlighted item', async () => {
    const backend = installMockBackend([
      makeSub('a', 'Item A', 'pending'),
      makeSub('b', 'Item B', 'pending'),
    ]);
    renderModView();

    await screen.findByText('Item A');
    await screen.findByText('Item B');

    // Highlight starts on the first item; move it down one to Item B, then reject.
    await userEvent.keyboard('j');
    await userEvent.keyboard('r');

    await waitFor(() => expect(backend.patches).toContainEqual({ id: 'b', status: 'rejected' }));
    expect(backend.patches).not.toContainEqual({ id: 'a', status: 'rejected' });
  });

  it('does not fire shortcuts while typing in the note field', async () => {
    const backend = installMockBackend([makeSub('a', 'Item A', 'pending')]);
    const user = userEvent.setup();
    renderModView();

    await screen.findByText('Item A');
    await user.click(screen.getByRole('button', { name: /add note/i }));
    await user.type(screen.getByPlaceholderText(/skip to/i), 'a whole sentence about a video');

    expect(backend.patches).toHaveLength(0);
  });

  it('opens the shortcuts modal on "?"', async () => {
    installMockBackend([makeSub('a', 'Item A', 'pending')]);
    renderModView();

    await screen.findByText('Item A');
    await userEvent.keyboard('?');

    expect(await screen.findByText(/keyboard shortcuts/i)).toBeInTheDocument();
  });
});

// Sending an approved item straight into a segment — driven by the same
// canCurate boolean for both a curate-authorized mod and the streamer (see
// sessionCanCurate/ModView's canCurate prop), never by role directly.
describe('ModView — approve into a segment', () => {
  // React Query's cache outlives client-side navigation, so a curate mod
  // coming from the deck lands here with the deck's segments entry already
  // cached. That entry used to be a different shape from the mod view's, and
  // `segments.map` threw on mount.
  it('mounts cleanly over the segments cache the deck leaves behind', async () => {
    installMockBackend([makeSub('a', 'Item A', 'pending')], [{ id: 'seg-1', name: 'Politics' }]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.segments('mock-stream'), {
      segments: [{ id: 'seg-1', name: 'Politics', position: 0, collapsed: false }],
      ungroupedPosition: 0,
    });
    const user = userEvent.setup();
    renderModView({ isMod: true, canCurate: true, client });

    await screen.findByText('Item A');
    await user.click(await screen.findByRole('button', { name: /approve into a segment/i }));
    expect(await screen.findByText('Politics')).toBeInTheDocument();
  });

  it('is unavailable without canCurate, even for a mod', async () => {
    installMockBackend([makeSub('a', 'Item A', 'pending')], [{ id: 'seg-1', name: 'Politics' }]);
    renderModView({ isMod: true, canCurate: false });

    await screen.findByText('Item A');
    expect(screen.queryByRole('button', { name: /approve into a segment/i })).not.toBeInTheDocument();
  });

  it('lets a curate-authorized mod approve into a chosen segment', async () => {
    const backend = installMockBackend(
      [makeSub('a', 'Item A', 'pending')],
      [{ id: 'seg-1', name: 'Politics' }],
    );
    const user = userEvent.setup();
    renderModView({ isMod: true, canCurate: true });

    await screen.findByText('Item A');
    await user.click(await screen.findByRole('button', { name: /approve into a segment/i }));
    await user.click(await screen.findByText('Politics'));

    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: 'a', status: 'approved', segment_id: 'seg-1' }),
    );
  });

  it('lets the streamer (isMod false, canCurate true) approve into a segment too', async () => {
    const backend = installMockBackend(
      [makeSub('a', 'Item A', 'pending')],
      [{ id: 'seg-1', name: 'Politics' }],
    );
    const user = userEvent.setup();
    renderModView({ isMod: false, canCurate: true });

    await screen.findByText('Item A');
    await user.click(await screen.findByRole('button', { name: /approve into a segment/i }));
    await user.click(await screen.findByText('Politics'));

    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: 'a', status: 'approved', segment_id: 'seg-1' }),
    );
  });

  it('routes the focused item into the Nth segment on a number-key shortcut', async () => {
    const backend = installMockBackend(
      [makeSub('a', 'Item A', 'pending')],
      [{ id: 'seg-1', name: 'Politics' }, { id: 'seg-2', name: 'Tech' }],
    );
    renderModView({ isMod: true, canCurate: true });

    await screen.findByText('Item A');
    // Segments load asynchronously; wait for the picker to confirm they're in.
    await screen.findByRole('button', { name: /approve into a segment/i });
    await userEvent.keyboard('2');

    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: 'a', status: 'approved', segment_id: 'seg-2' }),
    );
  });

  it('shows which mod approved an already-approved item, on the Approved tab', async () => {
    installMockBackend([
      makeSub('a', 'Item A', 'approved', { approved_by_login: 'somemod', approved_by_display_name: 'SomeMod' }),
    ]);
    const user = userEvent.setup();
    renderModView({ isMod: true, canCurate: true });

    await user.click(await screen.findByText(/approved \(1\)/i));

    expect(await screen.findByText(/by SomeMod/)).toBeInTheDocument();
  });

  it('shows no approver marker on the Approved tab when the streamer approved it themselves', async () => {
    installMockBackend([makeSub('a', 'Item A', 'approved')]);
    const user = userEvent.setup();
    renderModView({ isMod: false, canCurate: true });

    await user.click(await screen.findByText(/approved \(1\)/i));

    // "· by <name>" (the approver marker) is distinct from "submitted by
    // <login>" (SubmissionCard's own, unrelated line) — this only checks
    // for the former, since makeSub's default submitter_login always
    // renders the latter.
    await screen.findByText('Item A');
    expect(screen.queryByText(/·\s*by\s/)).not.toBeInTheDocument();
  });

  it('clears the segment on Undo so a later plain approve does not inherit it', async () => {
    const backend = installMockBackend(
      [makeSub('a', 'Item A', 'pending')],
      [{ id: 'seg-1', name: 'Politics' }],
    );
    const user = userEvent.setup();
    renderModView({ isMod: true, canCurate: true });

    await screen.findByText('Item A');
    await user.click(await screen.findByRole('button', { name: /approve into a segment/i }));
    await user.click(await screen.findByText('Politics'));
    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: 'a', status: 'approved', segment_id: 'seg-1' }),
    );

    await user.click(await screen.findByRole('button', { name: /undo/i }));

    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: 'a', status: 'pending', segment_id: null }),
    );
  });
});

// Some mods' browsers won't let them right-click → copy link address on the
// card (extension/lockdown quirks) — see ModView.tsx's Copy link button.
describe('ModView — copy link', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    // jsdom's navigator.clipboard is a getter-only own property — delete
    // the per-test override rather than leaving it to leak into other files.
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it('copies the item URL to the clipboard, on every status tab', async () => {
    installMockBackend([makeSub('a', 'Item A', 'pending')]);
    const user = userEvent.setup();
    // userEvent.setup() installs its own virtual clipboard — define the mock
    // after it, or this override gets silently clobbered.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderModView();

    await screen.findByText('Item A');
    await user.click(screen.getByRole('button', { name: /copy link/i }));

    expect(writeText).toHaveBeenCalledWith('https://example.com/a');
    expect(await screen.findByRole('button', { name: /copied/i })).toBeInTheDocument();
  });
});
