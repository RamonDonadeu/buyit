import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('./storage', () => ({ storage: { get: async () => null, set: async () => {}, remove: async () => {} } }));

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
