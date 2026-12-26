import { Platform } from 'react-native';
import { forgetKept, keepUser, readKeptUser } from './kept';
import type { CostFigures, RecipeCost } from './machines/cost';
import type { Ingredient, RecipeInput } from './machines/recipe-form';
import type { Choice, MatchInput, Reviewed, Suggestion, Wanted } from './machines/review';
import { refreshRejected } from './machines/session';
import type { Meal, Menu } from './machines/week';
import { storage } from './storage';

// Android emulator reaches the host machine at 10.0.2.2. On a real phone set EXPO_PUBLIC_API_URL
// to your server (or your PC's LAN IP while developing). The production web build uses a path on
// its own origin ("/api"), which only makes sense on web: native needs an absolute URL.
const DEFAULT_URL = Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://localhost:3000';
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || DEFAULT_URL).replace(/\/+$/, '');

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  plan: string;
}

export interface Session {
  user: User;
  accessToken: string;
  refreshToken: string;
}

export interface Household {
  id: string;
  name: string;
  size: number;
  preferredStoreId: string;
  role: string;
  members: { id: string; name: string; avatarUrl: string | null }[];
}

export interface ListSummary {
  id: string;
  name: string;
  householdId: string;
  itemCount: number;
  checkedCount: number;
}

export interface ListItem {
  id: string;
  name: string;
  quantity: number;
  checked: boolean;
  product: { id: string; thumbnail: string | null; packaging: string | null; price: string | null } | null;
}

export interface ListDetail {
  id: string;
  name: string;
  items: ListItem[];
  estimatedTotal: string;
}

export interface ProductHit {
  id: string;
  storeId: string;
  storeName: string;
  name: string;
  packaging: string | null;
  thumbnail: string | null;
  price: string | null;
  /** Price before the offer / price drop; null when not discounted. */
  regularPrice: string | null;
  referencePrice: string | null;
  referenceFormat: string | null;
  /** Product type used to group results, e.g. "Leche y bebidas vegetales". */
  category: string;
  isFavorite: boolean;
}

export interface SearchPage {
  items: ProductHit[];
  nextOffset: number | null;
}

export interface CategoryNode {
  name: string;
  count: number;
  subs: { name: string; count: number }[];
}

export interface Store {
  id: string;
  name: string;
  productCount: number;
}

export interface RecipeSummary {
  id: string;
  name: string;
  servings: number;
  prepMinutes: number | null;
  tags: string[];
  /** File name of the photo, see photoUrl. */
  photo: string | null;
  ingredientCount: number;
}

export interface Recipe {
  id: string;
  householdId: string;
  name: string;
  servings: number;
  steps: string;
  prepMinutes: number | null;
  tags: string[];
  photo: string | null;
  /** How many menu entries show it. */
  menuUses: number;
  ingredients: Ingredient[];
}

/** Photo names are unguessable and never reused, so the image needs no session and caches forever. */
export const photoUrl = (name: string | null) => (name ? `${API_URL}/photos/${name}` : null);

export class ApiError extends Error {
  constructor(public code: string, public status: number) {
    super(code);
  }
}

const REFRESH_KEY = 'refreshToken';
/** How long reads and the app start wait for a refresh. It goes on: its answer holds the only valid token. */
const REFRESH_LIMIT_MS = 20_000;
/** A refresh is lost once the server has answered this many checks, one every 10 s, and never the refresh. */
const REFRESH_LOST_AFTER_CHECKS = 15;
const REFRESH_CHECK_MS = 10_000;
/** Tokens tried in one refresh while other tabs keep saving newer ones. */
const REFRESH_MAX_TRIES = 5;
let accessToken: string | null = null;
// Whose session this is, from the first moment the user is on screen.
let accountId: string | null = null;

/** Told what the server said about the session, every time a refresh ends, however late. */
interface SessionListener {
  expired: () => void;
  restored: (user: User) => void;
}
let listener: SessionListener | null = null;
export const setSessionListener = (l: SessionListener | null) => {
  listener = l;
};

/**
 * Outcome of resuming the saved session. "unreachable" (offline / server down) is NOT the same as
 * "none": the saved session is kept and must never be treated as a logout (see machines/session.ts).
 */
export type RestoreResult = { kind: 'restored'; session: Session } | { kind: 'none' } | { kind: 'unreachable' };

// The one refresh in flight (refresh tokens are single-use). It can outlive the callers that asked for it.
let refreshing: Promise<RestoreResult> | null = null;

/**
 * Authenticated request: on 401, or with no access token yet (the app opened with the kept user), it
 * refreshes the session once and then sends it.
 * Only a refresh the server rejects ends the session; a network failure just fails this request.
 */
async function authed<T>(path: string, init: RequestInit = {}, slot?: string): Promise<T> {
  const account = accountId;
  if (accessToken || !account) {
    try {
      return await request<T>(path, init, true, slot);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
    }
  }
  // A change waits for as long as it takes: giving up would undo it on screen.
  const result = await (init.method ? api.refresh() : api.restore());
  if (result.kind === 'unreachable') throw new ApiError('network_error', 0);
  if (result.kind === 'none') throw new ApiError('unauthorized', 401);
  // Another tab changed the account: what the previous one asked for must not be done as this one.
  if (account && account !== result.session.user.id) throw new ApiError('account_changed', 401);
  return request<T>(path, init, true, slot);
}

const json = (body: unknown) => JSON.stringify(body);

// Browsers may keep GET responses in their HTTP cache; API data is per user and must never come
// back stale. Not on native: React Native's fetch polyfill rewrites the URL for "no-store".
const NO_HTTP_CACHE: RequestInit = Platform.OS === 'web' ? { cache: 'no-store' } : {};

/**
 * Last full answer of each polled endpoint. When the server says it has not changed (304) the same
 * object comes back, so nothing is downloaded and React sees equal state and skips the render.
 */
const lastAnswers = new Map<string, { path: string; etag: string; body: unknown }>();

async function request<T>(path: string, init: RequestInit = {}, auth = false, slot?: string): Promise<T> {
  const answer = slot === undefined ? undefined : lastAnswers.get(slot);
  const known = answer?.path === path ? answer : undefined;
  const account = accountId;
  // Only declare JSON when there is a body: an empty JSON body is rejected by the server.
  const headers: Record<string, string> = {
    ...(init.body ? { 'content-type': 'application/json' } : {}),
    ...(known ? { 'if-none-match': known.etag } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };
  if (auth && accessToken) headers.authorization = `Bearer ${accessToken}`;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers, ...NO_HTTP_CACHE });
  } catch {
    throw new ApiError('network_error', 0);
  }
  if (res.status === 204) return undefined as T;
  if (res.status === 304 && known) return known.body as T;
  const body = await res.json().catch(() => {
    // Cut off halfway (dropped connection, cancelled poll): not an empty answer.
    if (res.ok) throw new ApiError('network_error', 0);
    return {};
  });
  if (!res.ok) throw new ApiError(body.error ?? 'unknown_error', res.status);
  const etag = res.headers.get('etag');
  // Not if it arrives after signing out or changing account.
  if (slot !== undefined && etag && account === accountId) lastAnswers.set(slot, { path, etag, body });
  return body as T;
}

async function persist(session: Session): Promise<Session> {
  if (accountId !== session.user.id) lastAnswers.clear();
  accessToken = session.accessToken;
  accountId = session.user.id;
  await storage.set(REFRESH_KEY, session.refreshToken).catch(async () => {
    // Storage full: the session matters more than what is kept to open faster.
    await forgetKept();
    await storage.set(REFRESH_KEY, session.refreshToken);
  });
  await keepUser(session);
  return session;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Cancels a refresh that will never be answered, so that a new one can start. The proxy ends a request
 * after 60 s, so an answer missing after 150 s of a working connection is not coming. Time offline or
 * asleep does not count: an answer may still be on its way then, and cancelling would throw it away.
 * It is also cancelled when another tab saves a newer token, which is the good one from then on.
 */
async function cancelWhenLost(refresh: AbortController, refreshToken: string) {
  for (let checks = 0; checks < REFRESH_LOST_AFTER_CHECKS; ) {
    await wait(REFRESH_CHECK_MS);
    if (refresh.signal.aborted) return;
    if (await savedNewer(refreshToken)) break;
    const check = new AbortController();
    const limit = setTimeout(() => check.abort(), REFRESH_CHECK_MS);
    await request('/health', { signal: check.signal }).then(() => checks++, () => {});
    clearTimeout(limit);
  }
  refresh.abort();
}

/** Another tab saved a different token, by refreshing the session or by signing in. */
const savedNewer = async (sent: string) => refreshRejected(sent, await storage.get(REFRESH_KEY)) === 'retry';

async function refreshSession(tries = 1): Promise<RestoreResult> {
  const tryNewer = (): RestoreResult | Promise<RestoreResult> =>
    tries < REFRESH_MAX_TRIES ? refreshSession(tries + 1) : { kind: 'unreachable' };
  const refreshToken = await storage.get(REFRESH_KEY);
  if (!refreshToken) {
    await forgetKept();
    return { kind: 'none' };
  }
  const call = new AbortController();
  cancelWhenLost(call, refreshToken);
  try {
    const session = await request<Session>('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
      signal: call.signal,
    });
    const stored = await storage.get(REFRESH_KEY);
    if (stored === refreshToken) return { kind: 'restored', session: await persist(session) };
    // Signed out meanwhile, here or in another tab, or a newer token was saved, maybe of another
    // account: this answer is void, and its token must not stay valid.
    revoke(session.refreshToken);
    return stored ? tryNewer() : { kind: 'none' };
  } catch (e) {
    if (await savedNewer(refreshToken)) return tryNewer();
    // The server said no (expired, revoked, malformed): the session is over, drop the token.
    // 408/429 are "try again later", like a network failure.
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
      await storage.remove(REFRESH_KEY);
      await forgetKept();
      return { kind: 'none' };
    }
    // Network failure, 5xx, rate limit…: we just couldn't ask. Keep the token.
    return { kind: 'unreachable' };
  } finally {
    call.abort(); // ends the checks
  }
}

const revoke = (refreshToken: string) =>
  request('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken }) }).catch(() => {});

export const api = {
  register: (b: { email: string; password: string; name: string }) =>
    request<Session>('/auth/register', { method: 'POST', body: JSON.stringify(b) }).then(persist),

  login: (b: { email: string; password: string }) =>
    request<Session>('/auth/login', { method: 'POST', body: JSON.stringify(b) }).then(persist),

  google: (idToken: string) =>
    request<Session>('/auth/google', { method: 'POST', body: JSON.stringify({ idToken }) }).then(persist),

  /** Resumes the session from the stored refresh token, joining the refresh in flight if there is one. */
  refresh(): Promise<RestoreResult> {
    refreshing ??= refreshSession()
      .then((result) => {
        if (result.kind === 'restored') listener?.restored(result.session.user);
        if (result.kind === 'none') listener?.expired();
        return result;
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  },

  /** Same, but "unreachable" after a while. The refresh goes on and its answer still counts. */
  restore(): Promise<RestoreResult> {
    return Promise.race([api.refresh(), wait(REFRESH_LIMIT_MS).then((): RestoreResult => ({ kind: 'unreachable' }))]);
  },

  /**
   * Whether the server has confirmed the session, asking only if it has not yet: right after a refresh
   * ends, the screens may still show the session as unconfirmed.
   */
  async confirmed(): Promise<boolean> {
    return accessToken !== null || (await api.restore()).kind !== 'unreachable';
  },

  /** The last known user of the saved session, to open before the server confirms it. */
  async keptUser(): Promise<User | null> {
    const user = await readKeptUser(await storage.get(REFRESH_KEY));
    accountId = user?.id ?? null;
    return user;
  },

  households: () => authed<Household[]>('/households'),
  updateHousehold: (id: string, b: { name?: string; size?: number; preferredStoreId?: string }) =>
    authed<Household>(`/households/${id}`, { method: 'PATCH', body: json(b) }),
  createInvite: (id: string) =>
    authed<{ code: string; expiresAt: string }>(`/households/${id}/invites`, { method: 'POST' }),
  joinHousehold: (code: string) => authed<Household>('/households/join', { method: 'POST', body: json({ code }) }),

  recipes: (householdId: string, p: { q?: string; tags?: string[] } = {}) => {
    const qs = new URLSearchParams();
    if (p.q) qs.set('q', p.q);
    if (p.tags?.length) qs.set('tags', p.tags.join(','));
    return authed<RecipeSummary[]>(`/households/${householdId}/recipes?${qs}`);
  },
  recipe: (id: string) => authed<Recipe>(`/recipes/${id}`),
  createRecipe: (householdId: string, b: RecipeInput) =>
    authed<Recipe>(`/households/${householdId}/recipes`, { method: 'POST', body: json(b) }),
  updateRecipe: (id: string, b: RecipeInput) => authed<Recipe>(`/recipes/${id}`, { method: 'PUT', body: json(b) }),
  deleteRecipe: (id: string) => authed<void>(`/recipes/${id}`, { method: 'DELETE' }),
  setRecipePhoto: (id: string, jpeg: Blob) =>
    authed<Recipe>(`/recipes/${id}/photo`, { method: 'PUT', body: jpeg, headers: { 'content-type': 'image/jpeg' } }),
  removeRecipePhoto: (id: string) => authed<Recipe>(`/recipes/${id}/photo`, { method: 'DELETE' }),

  /** With `merge`, repeated ingredients come back added up in one line. */
  matchIngredients: (householdId: string, ingredients: MatchInput[], merge: boolean) =>
    authed<{ storeId: string; items: Suggestion[] }>(`/households/${householdId}/ingredients/match`, {
      method: 'POST',
      body: json({ ingredients, merge }),
    }),
  saveChoices: (householdId: string, choices: Choice[]) =>
    authed<void>(`/households/${householdId}/ingredients/choices`, { method: 'PUT', body: json({ choices }) }),
  recipeCost: (id: string) => authed<RecipeCost>(`/recipes/${id}/cost`),
  recipeCosts: (householdId: string) =>
    authed<(CostFigures & { recipeId: string })[]>(`/households/${householdId}/recipe-costs`),
  sendIngredients: (householdId: string, b: Reviewed & { listId: string; batchId: string }) =>
    authed<{ added: number }>(`/households/${householdId}/ingredients/send`, { method: 'POST', body: json(b) }),

  menu: (householdId: string, from: string, to: string) =>
    authed<Menu>(`/households/${householdId}/menu?from=${from}&to=${to}`),
  /** What the recipes planned on those days need, scaled to each meal's diners. */
  menuIngredients: (householdId: string, days: string[]) =>
    authed<{ ingredients: Wanted[] }>(`/households/${householdId}/menu/ingredients?days=${days.join(',')}`),
  copyPreviousWeek: (householdId: string, b: { week: string; replace: boolean }) =>
    authed<{ copied: number; previousEmpty: boolean }>(`/households/${householdId}/menu/copy`, {
      method: 'POST',
      body: json(b),
    }),
  addMenuEntry: (householdId: string, b: { date: string; meal: Meal } & ({ recipeId: string } | { text: string })) =>
    authed<{ id: string }>(`/households/${householdId}/menu`, { method: 'POST', body: json(b) }),
  moveMenuEntry: (id: string, move: -1 | 1) => authed<void>(`/menu/${id}`, { method: 'PATCH', body: json({ move }) }),
  removeMenuEntry: (id: string) => authed<void>(`/menu/${id}`, { method: 'DELETE' }),
  /** `diners: null` goes back to the household's size. */
  setMenuDiners: (householdId: string, b: { date: string; meal: Meal; diners: number | null }) =>
    authed<void>(`/households/${householdId}/menu/diners`, { method: 'PUT', body: json(b) }),

  lists: (signal?: AbortSignal) => authed<ListSummary[]>('/lists', { signal }, 'lists'),
  createList: (householdId: string, name: string) =>
    authed<{ id: string }>('/lists', { method: 'POST', body: json({ householdId, name }) }),
  list: (id: string, signal?: AbortSignal) => authed<ListDetail>(`/lists/${id}`, { signal }, 'list'),
  deleteList: (id: string) => authed<void>(`/lists/${id}`, { method: 'DELETE' }),
  addItem: (listId: string, b: { productId?: string; name?: string; quantity?: number }) =>
    authed<{ id: string }>(`/lists/${listId}/items`, { method: 'POST', body: json(b) }),
  updateItem: (id: string, b: { checked?: boolean; quantity?: number }) =>
    authed<unknown>(`/items/${id}`, { method: 'PATCH', body: json(b) }),
  deleteItem: (id: string) => authed<void>(`/items/${id}`, { method: 'DELETE' }),
  clearChecked: (listId: string) => authed<void>(`/lists/${listId}/checked`, { method: 'DELETE' }),
  uncheckAll: (listId: string) => authed<{ restored: number }>(`/lists/${listId}/uncheck-all`, { method: 'POST' }),
  stores: () => authed<Store[]>('/stores'),
  categories: (stores: string[], diet?: 'vegetarian' | 'vegan') => {
    const qs = new URLSearchParams();
    if (stores.length) qs.set('stores', stores.join(','));
    if (diet) qs.set('diet', diet);
    return authed<CategoryNode[]>(`/categories?${qs}`);
  },
  searchProducts: (p: { q: string; stores: string[]; offset: number; limit?: number; favorites?: boolean; offers?: boolean; cat1?: string; cat2?: string; diet?: 'vegetarian' | 'vegan' }) => {
    const qs = new URLSearchParams({ q: p.q, offset: String(p.offset), limit: String(p.limit ?? 30) });
    if (p.stores.length) qs.set('stores', p.stores.join(','));
    if (p.favorites) qs.set('favorites', '1');
    if (p.offers) qs.set('offers', '1');
    if (p.diet) qs.set('diet', p.diet);
    if (p.cat1) qs.set('cat1', p.cat1);
    if (p.cat2) qs.set('cat2', p.cat2);
    return authed<SearchPage>(`/products/search?${qs}`);
  },
  favoriteIds: () => authed<string[]>('/favorites/ids'),
  addFavorite: (productId: string) => authed<void>(`/favorites/${productId}`, { method: 'PUT' }),
  removeFavorite: (productId: string) => authed<void>(`/favorites/${productId}`, { method: 'DELETE' }),

  async logout(): Promise<void> {
    const refreshToken = await storage.get(REFRESH_KEY);
    accessToken = null;
    accountId = null;
    lastAnswers.clear();
    await storage.remove(REFRESH_KEY);
    await forgetKept();
    // Not awaited: with no network the user must still get out at once.
    if (refreshToken) revoke(refreshToken);
  },
};
