// Integration coverage for the deck's trickiest, most bug-prone path:
// markPlayed/removeFromQueue write to the server immediately (not delayed
// behind a cancellable timer — see their doc comments in DeckView.tsx for
// why: the deck is a shared, realtime-synced surface, and a delayed write
// means anyone reading during that window — a page reload, the mod view's
// on-air bar, the overlay, a second curator — sees the item as if it were
// never removed). These tests prove: the item never flashes back in even if
// a refetch lands while the write's own (short) network round-trip is still
// in flight, the write itself needs no artificial delay to persist, and
// Undo is a real compensating write, not a free cancellation, so it must
// actually restore the item once that write resolves too.
//
// This exact class of regression has broken before (see git history on
// suppressRefreshUntil/beginPendingWrite/settlePendingWrite) — this is the
// one place in the app that most needs a standing test rather than a
// rebuilt-from-scratch mock harness every time it's touched.

import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { DeckView } from './DeckView';

const SUB = {
  id: 'sub-1',
  url: 'https://www.reuters.com/world/us/senate-passes-budget-bill',
  kind: 'article',
  status: 'approved',
  title: 'Senate passes surprise budget bill in 3am vote',
  thumbnail_url: null,
  publisher: 'Reuters',
  author: null,
  duration_seconds: null,
  published_at: null,
  description: 'A short description.',
  summary: null,
  credibility_tag: 'mainstream',
  topics: [],
  dmca_risk: 'low',
  content_warning: null,
  related_coverage: null,
  archive_url: null,
  mod_notes: null,
  prep_note: null,
  trigger_warning: null,
  segment_id: null,
  position: 1,
  submitter_login: 'some_viewer',
  submitter_is_sub: true,
  submitter_is_mod: false,
  submitter_is_vip: false,
  created_at: '2026-07-08T00:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

/**
 * A minimal fake backend: the item is 'approved' until a PATCH sets it to
 * something else, exactly like the real API — GET always reflects current
 * server-side truth, so a refetch landing before a PATCH resolves would
 * legitimately still show the item, which is the whole point of holdNextPatch.
 */
function installMockBackend() {
  const state = { status: 'approved' as string, patchCalls: 0 };
  let patchGate: Promise<void> | null = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';

      if (url.startsWith('/api/queue') && method === 'GET') {
        const stillApproved = state.status === 'approved';
        return jsonResponse({
          submissions: stillApproved ? [SUB] : [],
          nowPlaying: null,
          counts: { pending: 0, approved: stillApproved ? 1 : 0, played: 0, rejected: 0, total: 1 },
        });
      }
      if (url === '/api/queue' && method === 'PATCH') {
        if (patchGate) await patchGate;
        state.patchCalls++;
        const body = JSON.parse(String(init?.body || '{}'));
        state.status = body.status;
        return jsonResponse({ submission: {} });
      }
      if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
      if (url.startsWith('/api/twitch/eventsub/status')) return jsonResponse({ connected: true });
      if (url.startsWith('/api/quick-links')) return jsonResponse({ links: [] });
      if (url.startsWith('/api/deck/now-playing')) return jsonResponse({ ok: true });
      return jsonResponse({});
    }),
  );

  return {
    state,
    // Delays the NEXT PATCH's resolution until the returned function is
    // called — lets a test force a refetch attempt while a write is
    // genuinely still in flight, the real-world race this file exists to
    // guard against (a reload, a realtime broadcast, a background poll
    // landing mid-write), without depending on a fixed artificial delay.
    holdNextPatch(): () => void {
      let release!: () => void;
      patchGate = new Promise<void>((r) => { release = r; });
      return () => {
        release();
        patchGate = null;
      };
    },
  };
}

function renderDeck(props: { chatEnabled?: boolean; curateOnly?: boolean; streamControlEnabled?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <DeckView displayName="Some Streamer" streamId="mock-stream" isAdmin={false} curateOnly={false} {...props} />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe('DeckView — mark played / undo', () => {
  afterEach(() => {
    // RTL's automatic afterEach(cleanup) only registers when Vitest's
    // globals are enabled (this file imports everything explicitly instead),
    // and Sonner's toast store is a module-level singleton that outlives
    // any one render — without both, state from one test leaks into the next.
    cleanup();
    toast.dismiss();
    vi.unstubAllGlobals();
  });

  it('does not flash the item back in if a refetch lands while the write is still in flight, and undo sends a real compensating write', async () => {
    const backend = installMockBackend();
    const user = userEvent.setup();
    const { client } = renderDeck();

    await screen.findByText(SUB.title);
    // Nothing is auto-selected on load anymore (see DeckView's play-order
    // effect) — the streamer has to click an item before it's "on air", so
    // the test does that click too, same as a real session would.
    await user.click(screen.getByText(SUB.title));
    const baselineCount = screen.getAllByText(SUB.title).length;

    // Hold the PATCH open so there's a real window to force a refetch into —
    // this is the race the fix closes: pendingWrites must suppress a GET
    // landing while our own write is genuinely still in flight, the same way
    // it always did, just over a real (short) network gap now instead of an
    // artificial 5s one.
    const releasePatch = backend.holdNextPatch();

    await user.click(screen.getByRole('button', { name: /played — next/i }));

    // Optimistic removal: gone immediately from both the active card and the sidebar.
    expect(screen.queryByText(SUB.title)).not.toBeInTheDocument();

    // Force exactly what a realtime broadcast or a background poll tick
    // does — invalidateQueries — while the PATCH is still held open. Pre-fix
    // (and pre-guard), this would bring the item back.
    await client.invalidateQueries();
    expect(screen.queryByText(SUB.title)).not.toBeInTheDocument();

    // Let the write actually complete — no artificial delay to wait out.
    releasePatch();
    await waitFor(() => expect(backend.state.patchCalls).toBe(1));
    expect(screen.queryByText(SUB.title)).not.toBeInTheDocument();

    // Undo now sends a REAL compensating write (status: 'approved'), not a
    // cancelled timer — confirm it actually fires and the item comes back
    // exactly once (no duplicate).
    const undoButton = await screen.findByRole('button', { name: /undo/i });
    await user.click(undoButton);
    await waitFor(() => expect(backend.state.patchCalls).toBe(2));
    expect(backend.state.status).toBe('approved');
    const restoredCount = screen.getAllByText(SUB.title).length;
    expect(restoredCount).toBe(1);
    expect(restoredCount).toBeLessThan(baselineCount);
  });

  it('marking played writes to the server immediately — no delay to wait out before it persists', async () => {
    const backend = installMockBackend();
    const user = userEvent.setup();
    renderDeck();

    await screen.findByText(SUB.title);
    // Same as above — select it first; nothing is auto-selected on load.
    await user.click(screen.getByText(SUB.title));
    await user.click(screen.getByRole('button', { name: /played — next/i }));

    // No 5s wait: the write fires as part of the click, not behind a timer.
    await waitFor(() => expect(backend.state.patchCalls).toBe(1));
    expect(backend.state.status).toBe('played');
    expect(screen.queryByText(SUB.title)).not.toBeInTheDocument();
  });

  it('middle-clicking a queue card opens its source link in a new tab without activating or selecting it', async () => {
    installMockBackend();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderDeck();

    const title = await screen.findByText(SUB.title);
    const card = title.closest('button');
    if (!card) throw new Error('expected the queue card to render as a button');

    // fireEvent has no built-in "auxclick" mapping (unlike "click"), so the
    // event is constructed directly — this is exactly what a real
    // middle-click dispatches.
    fireEvent(card, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));

    expect(openSpy).toHaveBeenCalledWith(SUB.url, '_blank', 'noopener,noreferrer');
    // Nothing is auto-selected on load (see DeckView's play-order effect), so
    // if the middle-click had also activated the card, the sidebar's "▶ NOW"
    // marker and the "Nothing on air yet" empty state would swap places.
    expect(screen.queryByText(/▶ NOW/)).not.toBeInTheDocument();
    expect(screen.getByText('Nothing on air yet.')).toBeInTheDocument();
  });
});

// The "mod: <name>" marker (SortableQueueItem's sidebar card and
// ActiveItemCard's badge row) — only set server-side when a mod, not the
// streamer, approved or added the item. See lib/curate.ts, the queue PATCH
// route, and supabase/migrations/…_add_submission_approver.sql.
describe('DeckView — mod approval marker', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // No PATCH path needed here — these tests only ever read the queue.
  function installBackendWith(sub: Record<string, unknown>) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/queue')) {
          return jsonResponse({
            submissions: [sub],
            nowPlaying: null,
            counts: { pending: 0, approved: 1, played: 0, rejected: 0, total: 1 },
          });
        }
        if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
        if (url.startsWith('/api/twitch/eventsub/status')) return jsonResponse({ connected: true });
        if (url.startsWith('/api/quick-links')) return jsonResponse({ links: [] });
        if (url.startsWith('/api/deck/now-playing')) return jsonResponse({ ok: true });
        return jsonResponse({});
      }),
    );
  }

  it('shows which mod approved an item, on both the sidebar card and the on-air card', async () => {
    installBackendWith({ ...SUB, id: 'sub-mod', approved_by_login: 'somemod', approved_by_display_name: 'SomeMod' });
    const user = userEvent.setup();
    renderDeck();

    const title = await screen.findByText(SUB.title);
    expect(await screen.findAllByText(/mod: SomeMod/)).not.toHaveLength(0);

    // Select it so the on-air card renders too, and check its badge row.
    await user.click(title);
    await waitFor(() => expect(screen.getAllByText(/mod: SomeMod/).length).toBeGreaterThanOrEqual(2));
  });

  it('shows no marker when the streamer approved or added the item (both fields null)', async () => {
    installBackendWith({ ...SUB, id: 'sub-streamer', approved_by_login: null, approved_by_display_name: null });
    renderDeck();

    await screen.findByText(SUB.title);
    expect(screen.queryByText(/mod:/)).not.toBeInTheDocument();
  });
});

// The streamer's override for the title shown on the overlay and in the chat
// post. It's saved via the queue PATCH (which the overlay and announce routes
// then read server-side), and the deck itself keeps showing the scraped title.
describe('DeckView — overlay/chat title override', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function installOverrideBackend() {
    const state = { ...SUB, title_override: null as string | null };
    const patches: { id: string; title_override?: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';

        if (url.startsWith('/api/queue') && method === 'GET') {
          return jsonResponse({
            submissions: [state],
            nowPlaying: null,
            counts: { pending: 0, approved: 1, played: 0, rejected: 0, total: 1 },
          });
        }
        if (url === '/api/queue' && method === 'PATCH') {
          const body = JSON.parse(String(init?.body || '{}'));
          if ('title_override' in body) {
            state.title_override = body.title_override;
            patches.push({ id: body.id, title_override: body.title_override });
          }
          return jsonResponse({ submission: state });
        }
        if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
        if (url.startsWith('/api/twitch/eventsub/status')) return jsonResponse({ connected: true });
        if (url.startsWith('/api/quick-links')) return jsonResponse({ links: [] });
        if (url.startsWith('/api/deck/now-playing')) return jsonResponse({ ok: true });
        return jsonResponse({});
      }),
    );

    return { patches };
  }

  it('saves an override, shows what viewers see, and can go back to the original', async () => {
    const backend = installOverrideBackend();
    const user = userEvent.setup();
    renderDeck();

    await user.click(await screen.findByText(SUB.title));
    await user.click(await screen.findByRole('button', { name: /override overlay\/chat title/i }));

    await user.type(screen.getByLabelText(/overlay and chat title/i), 'Senate budget vote, explained');
    await user.click(screen.getByRole('button', { name: /save title/i }));

    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: SUB.id, title_override: 'Senate budget vote, explained' }),
    );
    expect(await screen.findByText('Senate budget vote, explained')).toBeInTheDocument();
    // The deck's own headline is the scraped title, untouched.
    expect(screen.getAllByText(SUB.title).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: /edit overlay\/chat title/i }));
    await user.click(screen.getByRole('button', { name: /use original/i }));

    await waitFor(() => expect(backend.patches).toContainEqual({ id: SUB.id, title_override: null }));
    expect(screen.queryByText('Senate budget vote, explained')).not.toBeInTheDocument();
  });
});

// A note typed into the "Notes" box used to live only in local state until
// markPlayed finally wrote it into show_notes — so switching to another item
// and back silently dropped anything typed on an item not yet played. See
// DeckView's savePrepNote/onTakeawayBlur and the queue PATCH route's
// prep_note handling.
describe('DeckView — notes autosave', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const SUB_A = { ...SUB, id: 'sub-a', title: 'First item', prep_note: null };
  const SUB_B = { ...SUB, id: 'sub-b', title: 'Second item', prep_note: null };

  function installNotesBackend() {
    const state = new Map([
      [SUB_A.id, { ...SUB_A }],
      [SUB_B.id, { ...SUB_B }],
    ]);
    const patches: { id: string; prep_note?: string | null }[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';

        if (url.startsWith('/api/queue') && method === 'GET') {
          return jsonResponse({
            submissions: [...state.values()],
            nowPlaying: null,
            counts: { pending: 0, approved: state.size, played: 0, rejected: 0, total: state.size },
          });
        }
        if (url === '/api/queue' && method === 'PATCH') {
          const body = JSON.parse(String(init?.body || '{}'));
          const item = state.get(body.id);
          if (item && 'prep_note' in body) {
            item.prep_note = body.prep_note;
            patches.push({ id: body.id, prep_note: body.prep_note });
          }
          return jsonResponse({ submission: item ?? {} });
        }
        if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
        if (url.startsWith('/api/twitch/eventsub/status')) return jsonResponse({ connected: true });
        if (url.startsWith('/api/quick-links')) return jsonResponse({ links: [] });
        if (url.startsWith('/api/deck/now-playing')) return jsonResponse({ ok: true });
        return jsonResponse({});
      }),
    );

    return { patches };
  }

  it('persists a typed note on blur, and re-seeds it after switching to another item and back', async () => {
    const backend = installNotesBackend();
    const user = userEvent.setup();
    renderDeck();

    await screen.findByText('First item');
    await screen.findByText('Second item');

    // Activate the first item and type a note — the exact scenario reported:
    // jotting a timestamp to watch for, before the item's been played.
    await user.click(screen.getByText('First item'));
    const notes = await screen.findByPlaceholderText(/jot what to watch for/i);
    await user.type(notes, 'watch for the 4:32 mark');

    // Switching to the second item blurs the textarea first (standard DOM
    // focus order), which flushes the save immediately rather than waiting
    // out the debounce.
    await user.click(screen.getByText('Second item'));
    await waitFor(() =>
      expect(backend.patches).toContainEqual({ id: 'sub-a', prep_note: 'watch for the 4:32 mark' }),
    );

    // Coming back to the first item shows the persisted note, not a blank box.
    await user.click(screen.getByText('First item'));
    expect(await screen.findByDisplayValue('watch for the 4:32 mark')).toBeInTheDocument();
  });
});

// Accounts with no linked Twitch channel use the deck purely as an organizer:
// nothing that reads or posts to chat should be offered.
describe('DeckView — no linked Twitch channel', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function install() {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/queue')) {
        return jsonResponse({
          submissions: [SUB],
          nowPlaying: { id: SUB.id },
          counts: { pending: 0, approved: 1, played: 0, rejected: 0, total: 1 },
        });
      }
      if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
      if (url.startsWith('/api/quick-links')) return jsonResponse({ links: [] });
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('hides chat posting, the Mod View link and the chat status banner, and never polls EventSub', async () => {
    const fetchMock = install();
    renderDeck({ chatEnabled: false });

    await screen.findAllByText(SUB.title);
    expect(screen.queryByText('Post to chat')).not.toBeInTheDocument();
    expect(screen.queryByText(/Mod View/)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/twitch/eventsub'))).toBe(false);
  });

  it('still offers chat posting when a Twitch channel is linked', async () => {
    install();
    renderDeck();

    await screen.findAllByText(SUB.title);
    expect(await screen.findByText('Post to chat')).toBeInTheDocument();
  });
});

describe('DeckView — chat posting for a curating mod', () => {
  afterEach(() => {
    cleanup();
    toast.dismiss();
    vi.unstubAllGlobals();
  });

  const OTHER = { ...SUB, id: 'sub-2', title: 'A second story further down the deck', position: 2 };

  function install() {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = String(input);
      if (url.startsWith('/api/queue')) {
        return jsonResponse({
          submissions: [SUB, OTHER],
          nowPlaying: { id: SUB.id },
          counts: { pending: 0, approved: 2, played: 0, rejected: 0, total: 2 },
        });
      }
      if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    return () =>
      fetchMock.mock.calls
        .filter(([u]) => String(u) === '/api/deck/announce')
        .map(([, init]) => JSON.parse(String(init?.body)));
  }

  it('posts the on-air item straight away, and offers its link to copy', async () => {
    const posts = install();
    const user = userEvent.setup();
    renderDeck({ curateOnly: true });

    await user.click(await screen.findByText('Post to chat'));
    await waitFor(() => expect(posts()).toEqual([{ id: SUB.id, pin: false }]));
    await user.click(screen.getByText('Copy link'));
    expect(await navigator.clipboard.readText()).toBe(SUB.url);
  });

  it('asks before posting an item the mod is only previewing', async () => {
    const posts = install();
    const user = userEvent.setup();
    renderDeck({ curateOnly: true });

    await user.click(await screen.findByText(OTHER.title));
    await screen.findByRole('heading', { name: OTHER.title });
    await user.click(screen.getByText('Post to chat'));
    await user.click(await screen.findByText('Cancel'));
    expect(posts()).toEqual([]);

    await user.click(screen.getByText('Post to chat'));
    await user.click(await screen.findByText('Post anyway'));
    await waitFor(() => expect(posts()).toEqual([{ id: OTHER.id, pin: false }]));
  });
});

describe('DeckView — stream control links', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function install() {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/queue')) {
        return jsonResponse({ submissions: [], nowPlaying: null, counts: { pending: 0, approved: 0, played: 0, rejected: 0, total: 0 } });
      }
      if (url.startsWith('/api/segments')) return jsonResponse({ segments: [], ungroupedPosition: 0 });
      if (url.startsWith('/api/quick-links')) return jsonResponse({ links: [] });
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);
  }

  it('shows no links while the module is off', async () => {
    install();
    renderDeck();
    await screen.findAllByText('Shelf');
    expect(screen.queryByText('Stream Control')).not.toBeInTheDocument();
    expect(screen.queryByText('Relay')).not.toBeInTheDocument();
  });

  it('gives the streamer the panel and the relay', async () => {
    install();
    renderDeck({ streamControlEnabled: true });
    expect((await screen.findAllByText('Stream Control'))[0].closest('a')).toHaveAttribute('href', '/stream-control');
    expect(screen.getAllByText('Relay')[0].closest('a')).toHaveAttribute('href', '/stream-control/relay');
  });

  it('gives a curating mod the panel but never the relay', async () => {
    install();
    renderDeck({ streamControlEnabled: true, curateOnly: true });
    await screen.findAllByText('Stream Control');
    expect(screen.queryByText('Relay')).not.toBeInTheDocument();
  });
});
