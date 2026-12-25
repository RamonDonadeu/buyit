import type { ListItem, ListSummary, User } from '../api';

/**
 * What the device keeps to open without waiting for the network: the last known user and list.
 * Pure: lib/kept.ts does the storage. Anything missing, corrupt or of another account reads as null,
 * and the app then loads everything from the server.
 */
export interface KeptList {
  lists: ListSummary[];
  /** The list the items belong to: one of `lists`. */
  listId: string;
  items: ListItem[];
}

// Bump when the shape of what is kept changes, so an update ignores what the old version saved.
const VERSION = 1;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null;
const isText = (v: unknown): v is string => typeof v === 'string';

function parse(raw: string | null): Rec | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null');
    return isRec(v) && v.v === VERSION ? v : null;
  } catch {
    return null;
  }
}

/** The user is saved together with the refresh token of the same session, which ties them. */
export const encodeUser = (refreshToken: string, user: User) => JSON.stringify({ v: VERSION, refreshToken, user });

function readUser(raw: string | null) {
  const v = parse(raw);
  const user = v?.user;
  if (!v || !isRec(user) || !isText(user.id) || !isText(user.email) || !isText(user.name)) return null;
  return { refreshToken: v.refreshToken, user: user as unknown as User };
}

/** The kept user, only if they belong to the session saved now. */
export function decodeUser(raw: string | null, refreshToken: string | null): User | null {
  const kept = readUser(raw);
  return kept && refreshToken && kept.refreshToken === refreshToken ? kept.user : null;
}

/** Whose data is kept, whatever the session. */
export const keptUserId = (raw: string | null) => readUser(raw)?.user.id ?? null;

const isList = (v: unknown) => isRec(v) && isText(v.id) && isText(v.name) && isText(v.householdId);
const isItem = (v: unknown) =>
  isRec(v) &&
  isText(v.id) &&
  isText(v.name) &&
  typeof v.quantity === 'number' &&
  typeof v.checked === 'boolean' &&
  (v.product === null || (isRec(v.product) && isText(v.product.id)));

export const encodeList = (userId: string, kept: KeptList) => JSON.stringify({ v: VERSION, userId, ...kept });

export function decodeList(raw: string | null, userId: string): KeptList | null {
  const v = parse(raw);
  if (!v || v.userId !== userId || !Array.isArray(v.lists) || !Array.isArray(v.items)) return null;
  if (!v.lists.every(isList) || !v.items.every(isItem) || !v.lists.some((l) => l.id === v.listId)) return null;
  return { lists: v.lists, listId: v.listId as string, items: v.items };
}

/**
 * What to keep, from the last answers of the server: null when the items' list is gone. Never built
 * from what is on screen, which may hold changes the server does not have yet.
 */
export function snapshot(lists: ListSummary[], detail: { id: string; items: ListItem[] } | null): KeptList | null {
  return detail && lists.some((l) => l.id === detail.id) ? { lists, listId: detail.id, items: detail.items } : null;
}

/** Which list to open: the one chosen last. Its items are null when the kept ones are of another list. */
export function openKept(kept: KeptList, lastActive: string | null): { activeId: string; items: ListItem[] | null } {
  const activeId = kept.lists.find((l) => l.id === lastActive)?.id ?? kept.listId;
  return { activeId, items: activeId === kept.listId ? kept.items : null };
}
