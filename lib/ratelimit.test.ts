import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const limit = vi.hoisted(() => vi.fn());
vi.mock('@upstash/redis', () => ({ Redis: class {} }));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow = () => null;
    limit = limit;
  },
}));

let checkRateLimit: typeof import('./ratelimit').checkRateLimit;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://example.com');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 't');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  limit.mockReset().mockResolvedValue({ success: true, reset: 0 });
  vi.resetModules();
  ({ checkRateLimit } = await import('./ratelimit'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('checkRateLimit', () => {
  it('goes by Upstash when it answers', async () => {
    expect(await checkRateLimit('write', 'a')).toEqual({ ok: true });
    limit.mockResolvedValue({ success: false, reset: Date.now() + 4500 });
    expect(await checkRateLimit('write', 'a')).toEqual({ ok: false, retryAfterSeconds: 5 });
  });

  it('never asks Upstash about overlays, but still stops a runaway one', async () => {
    for (let i = 0; i < 10; i++) expect((await checkRateLimit('poll', 'a')).ok).toBe(true);
    expect(await checkRateLimit('poll', 'a')).toEqual({ ok: false, retryAfterSeconds: 10 });
    expect((await checkRateLimit('poll', 'b')).ok).toBe(true);
    expect((await checkRateLimit('subathon', 'a')).ok).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect((await checkRateLimit('poll', 'a')).ok).toBe(true);
    expect(limit).not.toHaveBeenCalled();
  });

  it('keeps limiting on its own while Upstash is failing, then tries it again', async () => {
    limit.mockRejectedValue(new Error('ERR max requests limit exceeded'));
    const oks = [];
    for (let i = 0; i < 4; i++) oks.push((await checkRateLimit('auth-email', 'a')).ok);
    expect(oks).toEqual([true, true, true, false]);
    expect(limit).toHaveBeenCalledTimes(1);
    limit.mockResolvedValue({ success: true, reset: 0 });
    vi.advanceTimersByTime(60_000);
    expect((await checkRateLimit('auth-email', 'a')).ok).toBe(true);
    expect(limit).toHaveBeenCalledTimes(2);
  });

  it('works without Upstash set up', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    expect((await checkRateLimit('question', 'a')).ok).toBe(true);
    expect((await checkRateLimit('question', 'a')).ok).toBe(false);
    expect(limit).not.toHaveBeenCalled();
  });
});
