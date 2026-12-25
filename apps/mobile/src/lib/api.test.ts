import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-secure-store', () => ({}));

const ana = { id: 'u1', email: 'ana@b.c', name: 'Ana', avatarUrl: null, plan: 'free' };
const leo = { ...ana, id: 'u2', name: 'Leo' };
const list = { id: 'l1', name: 'Mi compra', householdId: 'h1', itemCount: 0, checkedCount: 0 };
const kept = { lists: [list], listId: 'l1', items: [] };

let saved: Map<string, string>;
let full: (key: string) => boolean;
let calls: { path: string; token: string | null; body: { refreshToken?: string } }[];
let answer: (path: string, body: { refreshToken?: string }) => Promise<Response> | Response;

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const session = (n: number, user = ana) => reply(200, { user, accessToken: `a${n}`, refreshToken: `r${n}` });
const refreshes = () => calls.filter((c) => c.path === '/auth/refresh');

/** A fresh copy of the modules: the app just opened, with whatever is saved on the device. */
async function open() {
  vi.resetModules();
  return { ...(await import('./api')), ...(await import('./kept')) };
}

/** The device of someone who used the app before: token r1, kept user and list. */
async function openAsAna() {
  const app = await open();
  answer = () => session(1);
  await app.api.login({ email: '', password: '' });
  await app.keepList('u1', kept);
  calls = [];
  return open();
}

beforeEach(() => {
  saved = new Map();
  full = () => false;
  calls = [];
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full(k)) throw new Error('QuotaExceededError');
      saved.set(k, v);
    },
    removeItem: (k: string) => saved.delete(k),
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body as string) : {};
    calls.push({ path, token: (init.headers as Record<string, string>).authorization ?? null, body });
    return answer(path, body);
  });
});

describe('opening with the kept user', () => {
  it('reads the user and the list without the network', async () => {
    const app = await openAsAna();
    expect(await app.api.keptUser()).toEqual(ana);
    expect(await app.readKeptList('u1')).toMatchObject({ activeId: 'l1', items: [] });
    expect(calls).toEqual([]);
  });

  it('sends one refresh for everything asked at once, then the requests', async () => {
    const app = await openAsAna();
    answer = (path) => (path === '/auth/refresh' ? session(2) : reply(200, []));
    await Promise.all([app.api.restore(), app.api.lists(), app.api.list('l1'), app.api.favoriteIds()]);
    expect(refreshes()).toHaveLength(1);
    expect(calls.slice(1).map((c) => c.token)).toEqual(['Bearer a2', 'Bearer a2', 'Bearer a2']);
    expect(saved.get('refreshToken')).toBe('r2');
    expect(await (await open()).api.keptUser()).toEqual(ana);
  });

  it('keeps everything while offline', async () => {
    const app = await openAsAna();
    const expired = vi.fn();
    app.setSessionListener({ expired, restored: vi.fn() });
    answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(app.api.lists()).rejects.toMatchObject({ code: 'network_error' });
    expect(await app.api.restore()).toEqual({ kind: 'unreachable' });
    expect(expired).not.toHaveBeenCalled();
    expect([...saved.keys()].sort()).toEqual(['keptList', 'keptUser', 'refreshToken']);
  });

  describe('when the refresh is slow', () => {
    /** Answers the first refresh after `ms`; the API takes the old token for 60 s after rotating it. */
    async function slow(ms: number) {
      const app = await openAsAna();
      vi.useFakeTimers();
      const told = { expired: vi.fn(), restored: vi.fn() };
      app.setSessionListener(told);
      answer = (path) =>
        path === '/auth/refresh' ? new Promise((resolve) => setTimeout(() => resolve(session(2)), ms)) : reply(200, []);
      return { app, told };
    }
    afterEach(() => vi.useRealTimers());

    it.each([16, 60])('fails the requests after 15 s but still takes an answer of %i s', async (seconds) => {
      const { app, told } = await slow(seconds * 1000);
      const first = app.api.lists().catch((e) => e.code);
      await vi.advanceTimersByTimeAsync(15000);
      expect(await first).toBe('network_error');
      // The list keeps asking every few seconds meanwhile: never with a second refresh.
      for (let t = 15; t < seconds; t += 4) {
        app.api.lists().catch(() => {});
        await vi.advanceTimersByTimeAsync(Math.min(4, seconds - t) * 1000);
      }
      expect(refreshes()).toHaveLength(1);
      expect(told.restored).toHaveBeenCalledWith(ana);
      expect(told.expired).not.toHaveBeenCalled();
      expect(saved.get('refreshToken')).toBe('r2');
      expect(await app.api.lists()).toEqual([]);
      expect(refreshes()).toHaveLength(1);
    });

    it('drops one that never comes and recovers when the network returns', async () => {
      const { app, told } = await slow(Infinity);
      vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
        calls.push({ path: new URL(url).pathname, token: null, body: {} });
        return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      });
      const poll = async (seconds: number) => {
        for (let t = 0; t < seconds; t += 4) {
          app.api.lists().catch(() => {});
          await vi.advanceTimersByTimeAsync(4000);
        }
      };
      await poll(84);
      expect(refreshes()).toHaveLength(1);
      vi.stubGlobal('fetch', async (url: string) => (url.endsWith('/auth/refresh') ? session(2) : reply(200, [])));
      await poll(12);
      expect(told.restored).toHaveBeenCalledWith(ana);
      expect(told.expired).not.toHaveBeenCalled();
      expect(saved.get('refreshToken')).toBe('r2');
    });

    it('does not take a late answer after signing out', async () => {
      const { app, told } = await slow(30000);
      app.api.restore();
      await vi.advanceTimersByTimeAsync(20000);
      await app.api.logout();
      await vi.advanceTimersByTimeAsync(20000);
      expect(saved.size).toBe(0);
      expect(told.restored).not.toHaveBeenCalled();
    });
  });

  it('keeps the token when the answer was cut halfway', async () => {
    const app = await openAsAna();
    answer = () => new Response('{"user":{"id":', { status: 200 });
    expect(await app.api.restore()).toEqual({ kind: 'unreachable' });
    expect(saved.get('refreshToken')).toBe('r1');
  });
});

describe('erasing what is kept', () => {
  it('erases it when the server rejects the session', async () => {
    const app = await openAsAna();
    const expired = vi.fn();
    app.setSessionListener({ expired, restored: vi.fn() });
    answer = () => reply(401, { error: 'invalid_token' });
    await expect(app.api.lists()).rejects.toMatchObject({ status: 401 });
    expect(expired).toHaveBeenCalled();
    expect(saved.size).toBe(0);
  });

  it('erases it on sign out, and an answer still on its way does not save it again', async () => {
    const app = await openAsAna();
    answer = () => new Response(null, { status: 204 });
    await app.api.logout();
    await app.keepList('u1', kept);
    expect(saved.size).toBe(0);
  });

  it('does not bring the session back when it is refreshed after signing out', async () => {
    const app = await openAsAna();
    let arrive = (_: Response) => {};
    answer = (path) => (path === '/auth/refresh' ? new Promise((r) => (arrive = r)) : new Response(null, { status: 204 }));
    const refresh = app.api.restore();
    await vi.waitFor(() => expect(refreshes()).toHaveLength(1));
    await app.api.logout();
    arrive(session(2));
    expect(await refresh).toEqual({ kind: 'unreachable' });
    expect(saved.size).toBe(0);
    // The token of that late answer is not left valid on the server either.
    expect(calls.filter((c) => c.path === '/auth/logout').map((c) => c.body.refreshToken)).toEqual(['r1', 'r2']);
  });

  it('never shows it to another account', async () => {
    const app = await openAsAna();
    answer = () => session(3, leo);
    await app.api.login({ email: '', password: '' });
    expect(await app.api.keptUser()).toEqual(leo);
    expect(await app.readKeptList('u2')).toBeNull();
    expect(saved.has('keptList')).toBe(false);
    await app.keepList('u1', kept);
    expect(saved.has('keptList')).toBe(false);
  });

  it('ignores it when a version that does not know it changed the token', async () => {
    const app = await openAsAna();
    saved.set('refreshToken', 'other');
    expect(await app.api.keptUser()).toBeNull();
  });
});

describe('another tab', () => {
  /** A refresh in flight in this tab, and the function that answers it. */
  async function refreshInFlight() {
    const app = await openAsAna();
    await app.api.keptUser();
    const told = { expired: vi.fn(), restored: vi.fn() };
    app.setSessionListener(told);
    const ends: ((r: Response) => void)[] = [];
    answer = (path) => (path === '/auth/refresh' ? new Promise((r) => ends.push(r)) : new Response(null, { status: 204 }));
    const refresh = app.api.restore();
    await vi.waitFor(() => expect(ends).toHaveLength(1));
    return { app, told, refresh, ends };
  }

  it('signs out for good: the refresh in flight here does not undo it', async () => {
    const { told, refresh, ends } = await refreshInFlight();
    await (await open()).api.logout();
    ends[0](session(2));
    expect(await refresh).toEqual({ kind: 'none' });
    expect(saved.size).toBe(0);
    expect(told.expired).toHaveBeenCalled();
    expect(calls.filter((c) => c.path === '/auth/logout').map((c) => c.body.refreshToken)).toEqual(['r1', 'r2']);
  });

  it('signs in with another account: that session stays, and requests of the first one are not sent', async () => {
    const { app, told, refresh, ends } = await refreshInFlight();
    const pending = app.api.deleteItem('i1').catch((e) => e.code);
    const other = await open();
    await other.keepUser({ user: leo, accessToken: 'x', refreshToken: 'r9' });
    saved.set('refreshToken', 'r9');
    ends[0](session(2));
    await vi.waitFor(() => expect(ends).toHaveLength(2));
    expect(refreshes()[1].body.refreshToken).toBe('r9');
    ends[1](session(10, leo));
    expect(await refresh).toMatchObject({ kind: 'restored', session: { user: leo } });
    expect(told.restored).toHaveBeenCalledWith(leo);
    expect(await pending).toBe('account_changed');
    expect(calls.some((c) => c.path.startsWith('/items'))).toBe(false);
    expect(saved.get('refreshToken')).toBe('r10');
  });

  it('uses the token it rotated instead of signing out', async () => {
    const app = await openAsAna();
    answer = (_path, body) => {
      if (body.refreshToken !== 'r1') return session(3);
      saved.set('refreshToken', 'r2');
      return reply(401, { error: 'invalid_token' });
    };
    expect(await app.api.restore()).toMatchObject({ kind: 'restored' });
    expect(refreshes().map((c) => c.body.refreshToken)).toEqual(['r1', 'r2']);
    expect(saved.get('refreshToken')).toBe('r3');
  });
});

describe('full storage', () => {
  it('drops the kept list instead of leaving an old one', async () => {
    const app = await openAsAna();
    full = (k) => k === 'keptList';
    await app.keepList('u1', { ...kept, items: [{ id: 'i', name: 'Pan', quantity: 1, checked: false, product: null }] });
    expect(saved.has('keptList')).toBe(false);
  });

  it('makes room for the session', async () => {
    const app = await openAsAna();
    full = () => saved.has('keptList');
    answer = () => session(2);
    expect(await app.api.restore()).toMatchObject({ kind: 'restored' });
    expect(saved.get('refreshToken')).toBe('r2');
  });
});
