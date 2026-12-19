import { describe, expect, it } from 'vitest';
import { fetchWithRetry, mapLimit, parseRetryAfter } from './http.js';
import { RateLimitError } from './errors.js';

const noSleep = async () => {};

describe('fetchWithRetry', () => {
  it('retries 5xx then succeeds', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(calls < 3 ? 'oops' : 'ok', { status: calls < 3 ? 503 : 200 });
    }) as typeof fetch;
    const res = await fetchWithRetry(fake, 'https://x', {}, { sleep: noSleep });
    expect(res.status).toBe(200);
    expect(calls).toBe(3);
  });

  it('throws RateLimitError after repeated 429s', async () => {
    const fake = (async () =>
      new Response('', { status: 429, headers: { 'retry-after': '7' } })) as typeof fetch;
    await expect(
      fetchWithRetry(fake, 'https://x', {}, { retries: 2, sleep: noSleep }),
    ).rejects.toBeInstanceOf(RateLimitError);
  });

  it('retries network errors', async () => {
    let calls = 0;
    const fake = (async () => {
      if (++calls === 1) throw new TypeError('fetch failed');
      return new Response('ok');
    }) as typeof fetch;
    expect((await fetchWithRetry(fake, 'https://x', {}, { sleep: noSleep })).status).toBe(200);
  });

  it('does not retry 4xx', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response('', { status: 404 });
    }) as typeof fetch;
    expect((await fetchWithRetry(fake, 'https://x', {}, { sleep: noSleep })).status).toBe(404);
    expect(calls).toBe(1);
  });

  it('parses Retry-After', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter(null)).toBeNull();
  });
});

describe('mapLimit', () => {
  it('keeps order and respects the limit', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBeLessThanOrEqual(2);
  });
});
