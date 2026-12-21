import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const reader = vi.hoisted(() => vi.fn(() => ({ joined: [], reporting: true })));
vi.mock('@/lib/use-subathon-reader', () => ({ useSubathonReader: reader }));

import { defaultDesign } from '@/lib/subathon-design';
import { DEFAULT_OVERLAY_THEME } from '@/lib/theme';
import { SubathonOverlay } from './SubathonOverlay';

const STATE = {
  eventId: 'e1', title: 'Charity stream', goals: [{ label: 'Karaoke', total: 1000 }, { label: 'Hot wings', total: 1500 }], status: 'live', total: 1234, design: defaultDesign(DEFAULT_OVERLAY_THEME), canCount: false,
  channels: [{ id: '1', login: 'one', displayName: 'One', total: 1000 }, { id: '2', login: 'two', displayName: 'Two', total: 234 }],
};
const answer = (body: unknown, status = 200) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  reader.mockClear();
});

describe('SubathonOverlay', () => {
  it('shows the total, goals and split, and does not count on a shared link', async () => {
    answer(STATE);
    render(<SubathonOverlay token="t" showSplit />);
    expect(await screen.findByText('1,234')).toBeTruthy();
    expect(screen.getByText('/ 1,500 subs')).toBeTruthy();
    expect(screen.getAllByRole('progressbar').map((b) => b.getAttribute('aria-valuenow'))).toEqual(['100', '46']);
    expect(screen.getByText('Hot wings')).toBeTruthy();
    expect(screen.getAllByLabelText('Reached')).toHaveLength(1);
    expect(screen.getByText('Two')).toBeTruthy();
    expect(reader).toHaveBeenLastCalledWith(null);
  });

  it('counts on the private link until the event ends', async () => {
    answer({ ...STATE, canCount: true });
    render(<SubathonOverlay token="t" showSplit={false} />);
    await screen.findByText('1,234');
    expect(screen.queryByText('Two')).toBeNull();
    expect(reader).toHaveBeenLastCalledWith(expect.objectContaining({ token: 't', eventId: 'e1' }));
    cleanup();
    answer({ ...STATE, canCount: true, status: 'ended' });
    render(<SubathonOverlay token="t" showSplit />);
    await screen.findByText('1,234');
    expect(reader).toHaveBeenLastCalledWith(null);
  });

  it('follows the design, and shows goal pictures', async () => {
    const id = '0b5e54a4-0000-4000-8000-000000000001';
    answer({
      ...STATE,
      goals: [{ ...STATE.goals[0], image: id }, STATE.goals[1]],
      design: { ...STATE.design, showTitle: false, showTotal: false, opacity: 0, corners: 8 },
    });
    const { container } = render(<SubathonOverlay token="t" showSplit />);
    await screen.findByText('Hot wings');
    expect(screen.queryByText('Charity stream')).toBeNull();
    expect(screen.queryByText('1,234')).toBeNull();
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([`/api/subathon/image/${id}`]);
    const card = container.firstElementChild as HTMLElement;
    expect(card.style.borderRadius).toBe('8px');
    expect(card.style.boxShadow).toBe('');
  });

  it('says so when the link is dead', async () => {
    answer({ error: 'invalid token' }, 401);
    render(<SubathonOverlay token="t" showSplit />);
    expect(await screen.findByText(/doesn’t work anymore/)).toBeTruthy();
  });
});
