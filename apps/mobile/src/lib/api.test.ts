import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
const saved = vi.hoisted(() => new Map<string, string>());
vi.mock('./storage', () => ({
  storage: {
    get: async (k: string) => saved.get(k) ?? null,
    set: async (k: string, v: string) => void saved.set(k, v),
    remove: async (k: string) => void saved.delete(k),
  },
}));

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', fetchMock);

const { api } = await import('./api');

const answer = (body: unknown, etag?: string) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...(etag ? { etag } : {}) } });
const sentTag = (call: number) => (fetchMock.mock.calls[call][1]?.headers as Record<string, string>)['if-none-match'];

describe('conditional polling', () => {
  beforeEach(async () => {
    fetchMock.mockReset();
    await api.logout(); // forgets earlier answers
  });

  it('gives back the same object on a 304', async () => {
    fetchMock.mockResolvedValueOnce(answer({ items: [1] }, 'W/"a"'));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const first = await api.list('1');
    expect(sentTag(0)).toBeUndefined();
    expect(await api.list('1')).toBe(first);
    expect(sentTag(1)).toBe('W/"a"');
  });

  it('never sends the validator of another list, nor of another endpoint', async () => {
    fetchMock.mockImplementation(async () => answer({ items: [] }, 'W/"a"'));
    await api.list('1');
    await api.list('2');
    await api.lists();
    expect([sentTag(1), sentTag(2)]).toEqual([undefined, undefined]);
  });

  it('works with a server that sends no validator', async () => {
    fetchMock.mockImplementation(async () => answer({ items: [] }));
    await api.list('1');
    await api.list('1');
    expect(sentTag(1)).toBeUndefined();
  });

  it('forgets everything on logout', async () => {
    fetchMock.mockImplementation(async () => answer([], 'W/"a"'));
    await api.lists();
    await api.logout();
    await api.lists();
    expect(sentTag(1)).toBeUndefined();
  });

  it('treats a body cut off halfway as a network error and does not remember it', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"items":[', { headers: { etag: 'W/"a"' } }));
    fetchMock.mockResolvedValueOnce(answer({ items: [] }));
    await expect(api.list('1')).rejects.toMatchObject({ code: 'network_error' });
    await api.list('1');
    expect(sentTag(1)).toBeUndefined();
  });
});

describe('slow session refresh', () => {
  const TOKEN = 'refreshToken';
  let refreshes: { sent: string; reply: (token: string) => void; reject: () => void }[];
  let online: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    refreshes = [];
    online = true;
    saved.clear();
    saved.set(TOKEN, 'old');
    fetchMock.mockReset();
    fetchMock.mockImplementation((url, init) => {
      const path = String(url);
      return new Promise((resolve, fail) => {
        init?.signal?.addEventListener('abort', () => fail(new Error('aborted')));
        if (path.endsWith('/auth/refresh')) {
          refreshes.push({
            sent: JSON.parse(String(init?.body)).refreshToken,
            reply: (t) => resolve(answer({ user: {}, accessToken: `access-${t}`, refreshToken: t })),
            reject: () => resolve(new Response('{"error":"invalid_token"}', { status: 401 })),
          });
        } else if (online) resolve(answer({ ok: true }));
      });
    });
  });
  afterEach(async () => {
    refreshes.forEach((r) => r.reject());
    await vi.advanceTimersByTimeAsync(20_000);
    vi.useRealTimers();
  });

  const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

  it.each([25, 60])('keeps the session when the answer takes %i s', async (seconds) => {
    const first = api.restore();
    await pass(20);
    expect(await first).toEqual({ kind: 'unreachable' });
    // Polls go on asking meanwhile: they join the refresh in flight.
    const second = api.restore();
    await pass(seconds - 20);
    expect(refreshes).toHaveLength(1);
    refreshes[0].reply('new');
    await pass(20);
    expect((await second).kind).toBe(seconds === 25 ? 'restored' : 'unreachable');
    expect(saved.get(TOKEN)).toBe('new');
    await api.stores();
    expect((fetchMock.mock.lastCall?.[1]?.headers as Record<string, string>).authorization).toBe('Bearer access-new');
    api.restore();
    await pass(0);
    expect(refreshes.map((r) => r.sent)).toEqual(['old', 'new']);
  });

  it('holds changes during a slow refresh and saves each once, in order', async () => {
    const received: string[] = [];
    const plain = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url, init) => {
      if (init?.method !== 'PATCH') return plain(url, init);
      const auth = (init.headers as Record<string, string>).authorization;
      if (auth !== 'Bearer access-saves') return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }));
      received.push(String(url).split('/').pop() + String(init.body));
      return Promise.resolve(answer({ ok: true }));
    });
    // The store's queue: each change is sent when the one before it has ended.
    const first = api.updateItem('a', { checked: true });
    const second = first.then(() => api.updateItem('b', { quantity: 2 }));
    const third = second.then(() => api.updateItem('a', { checked: false }));
    await pass(25);
    expect(received).toEqual([]);
    refreshes[0].reply('saves');
    await pass(0);
    await third;
    expect(received).toEqual(['a{"checked":true}', 'b{"quantity":2}', 'a{"checked":false}']);
    expect(refreshes).toHaveLength(1);
  });

  it('lets a read give up while a change goes on waiting', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{"error":"unauthorized"}', { status: 401 }));
    const read = expect(api.stores()).rejects.toMatchObject({ code: 'network_error' });
    await pass(20);
    await read;
    expect(refreshes).toHaveLength(1);
  });

  it('starts over when the answer never comes, keeping the token', async () => {
    api.restore();
    await pass(149);
    api.restore();
    await pass(0);
    expect(refreshes).toHaveLength(1);
    await pass(2);
    expect(saved.get(TOKEN)).toBe('old');
    const again = api.restore();
    await pass(0);
    expect(refreshes).toHaveLength(2);
    refreshes[1].reply('new');
    expect((await again).kind).toBe('restored');
  });

  it('does not count time without network against the refresh', async () => {
    api.restore();
    online = false;
    await pass(1000);
    online = true;
    await pass(60);
    refreshes[0].reply('new');
    await pass(0);
    expect(refreshes).toHaveLength(1);
    expect(saved.get(TOKEN)).toBe('new');
  });

  it('drops a late answer after a sign out, here or in another tab', async () => {
    for (const signOut of [() => api.logout(), async () => void saved.delete(TOKEN)]) {
      refreshes = [];
      saved.set(TOKEN, 'old');
      api.restore();
      await pass(25);
      await signOut();
      refreshes[0].reply('new');
      await pass(0);
      expect(saved.has(TOKEN)).toBe(false);
      expect(await api.restore()).toEqual({ kind: 'none' });
    }
  });

  it('prefers a newer token saved meanwhile over the late answer', async () => {
    api.restore();
    await pass(25);
    saved.set(TOKEN, 'newer');
    refreshes[0].reply('new');
    await pass(0);
    expect(saved.get(TOKEN)).toBe('newer');
    expect(refreshes.map((r) => r.sent)).toEqual(['old', 'newer']);
  });

  it('follows newer tokens more than once, but not for ever', async () => {
    const twice = api.refresh();
    for (const newer of ['t1', 't2']) {
      await pass(0);
      saved.set(TOKEN, newer);
      refreshes.at(-1)!.reply('void');
    }
    await pass(0);
    refreshes[2].reply('good');
    expect((await twice).kind).toBe('restored');
    expect(saved.get(TOKEN)).toBe('good');

    refreshes = [];
    const endless = api.refresh();
    for (let i = 0; i < 5; i++) {
      await pass(0);
      saved.set(TOKEN, `n${i}`);
      if (i % 2) refreshes.at(-1)!.reject();
      else refreshes.at(-1)!.reply('void');
    }
    expect(await endless).toEqual({ kind: 'unreachable' });
    expect(refreshes).toHaveLength(5);
    expect(saved.get(TOKEN)).toBe('n4');
  });
});
