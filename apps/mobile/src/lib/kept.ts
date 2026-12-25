import { Platform } from 'react-native';
import type { Session, User } from './api';
import { decodeList, decodeUser, encodeList, encodeUser, keptUserId, openKept, type KeptList } from './machines/kept';
import { storage } from './storage';

const USER_KEY = 'keptUser';
const LIST_KEY = 'keptList';
// The key list-store.tsx saves the chosen list under.
export const ACTIVE_KEY = 'activeList';

// Native storage is SecureStore, meant for values of about 2 KB, and a list can take hundreds of KB: there
// the app starts from the server as always.
const enabled = Platform.OS === 'web';

let lastList: string | null = null;

/** Saves the user of a session just started or refreshed. Another account's list goes away. */
export async function keepUser({ refreshToken, user }: Session): Promise<void> {
  if (!enabled) return;
  try {
    if (keptUserId(await storage.get(USER_KEY)) !== user.id) await dropList();
    await storage.set(USER_KEY, encodeUser(refreshToken, user));
  } catch {
    // Storage full or blocked. What is saved is tied to the previous token, so it won't be used.
  }
}

export async function readKeptUser(refreshToken: string | null): Promise<User | null> {
  if (!enabled) return null;
  return decodeUser(await storage.get(USER_KEY).catch(() => null), refreshToken);
}

/** Keeps the last list the server sent, or nothing (null). */
export async function keepList(userId: string, kept: KeptList | null): Promise<void> {
  if (!enabled) return;
  try {
    // Signed out meanwhile, here or in another tab: an answer still on its way must not be saved.
    if (keptUserId(await storage.get(USER_KEY)) !== userId) return;
    if (!kept) return await dropList();
    const raw = encodeList(userId, kept);
    if (raw === lastList) return;
    await storage.set(LIST_KEY, raw);
    lastList = raw;
  } catch {
    await dropList();
  }
}

export async function readKeptList(userId: string) {
  if (!enabled) return null;
  try {
    const kept = decodeList(await storage.get(LIST_KEY), userId);
    return kept && { ...openKept(kept, await storage.get(ACTIVE_KEY)), kept };
  } catch {
    return null;
  }
}

async function dropList(): Promise<void> {
  lastList = null;
  await storage.remove(LIST_KEY).catch(() => {});
}

/** Erases everything kept: on sign out and when the session is rejected. */
export async function forgetKept(): Promise<void> {
  if (!enabled) return;
  await storage.remove(USER_KEY).catch(() => {});
  await dropList();
}
