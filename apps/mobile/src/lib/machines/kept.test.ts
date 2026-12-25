import { describe, expect, it } from 'vitest';
import type { ListItem, ListSummary } from '../api';
import { decodeList, decodeUser, encodeList, encodeUser, keptUserId, openKept, snapshot } from './kept';

const user = { id: 'u1', email: 'a@b.c', name: 'Ana', avatarUrl: null, plan: 'free' };
const list = (id: string): ListSummary => ({ id, name: id, householdId: 'h1', itemCount: 1, checkedCount: 0 });
const item: ListItem = { id: 'i1', name: 'Pan', quantity: 1, checked: false, product: null };
const kept = { lists: [list('a'), list('b')], listId: 'a', items: [item] };

describe('kept user', () => {
  it('is read back only with the session it was saved with', () => {
    const raw = encodeUser('t1', user);
    expect(decodeUser(raw, 't1')).toEqual(user);
    // Another account signed in, or a version of the app that does not keep the user rotated the token.
    expect(decodeUser(raw, 't2')).toBeNull();
    expect(decodeUser(raw, null)).toBeNull();
    expect(keptUserId(raw)).toBe('u1');
  });

  it('reads anything corrupt as nothing kept', () => {
    for (const raw of [null, '', '{', 'null', '[]', '"x"', '{"v":1}', '{"v":1,"refreshToken":"t1","user":{"id":1}}']) {
      expect(decodeUser(raw, 't1')).toBeNull();
    }
    expect(decodeUser(encodeUser('t1', user).replace('"v":1', '"v":0'), 't1')).toBeNull();
  });
});

describe('kept list', () => {
  it('is never read by another account', () => {
    const raw = encodeList('u1', kept);
    expect(decodeList(raw, 'u1')).toEqual(kept);
    expect(decodeList(raw, 'u2')).toBeNull();
  });

  it('reads anything corrupt as nothing kept, never as an empty list', () => {
    const raw = encodeList('u1', kept);
    expect(decodeList(null, 'u1')).toBeNull();
    expect(decodeList(raw.slice(0, -10), 'u1')).toBeNull();
    for (const bad of [
      { ...kept, items: undefined },
      { ...kept, items: [{ ...item, quantity: '1' }] },
      { ...kept, items: [{ ...item, product: {} }] },
      { ...kept, lists: [{ id: 'a' }] },
      { ...kept, listId: 'gone' },
    ]) {
      expect(decodeList(encodeList('u1', bad as never), 'u1')).toBeNull();
    }
  });

  it('keeps an empty list as empty', () => {
    expect(decodeList(encodeList('u1', { ...kept, items: [] }), 'u1')?.items).toEqual([]);
  });

  it('keeps nothing when the list of the items is unknown or gone', () => {
    expect(snapshot(kept.lists, { id: 'a', items: [item] })).toEqual(kept);
    expect(snapshot(kept.lists, null)).toBeNull();
    expect(snapshot([list('b')], { id: 'a', items: [item] })).toBeNull();
  });

  it('opens the list chosen last, whose items may be unknown', () => {
    expect(openKept(kept, 'a')).toEqual({ activeId: 'a', items: [item] });
    expect(openKept(kept, 'b')).toEqual({ activeId: 'b', items: null });
    expect(openKept(kept, 'gone')).toEqual({ activeId: 'a', items: [item] });
    expect(openKept(kept, null)).toEqual({ activeId: 'a', items: [item] });
  });
});
