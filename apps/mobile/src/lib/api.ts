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
// How long a read, or opening the app, waits for the refresh it needs. The refresh itself goes on: its answer has the
// only token that is still good once the API's grace for the old one (60 s) is over.
const REFRESH_WAIT_MS = 15000;
// A connection that died never answers. Longer than that grace and than the proxy's 60 s limit, so
// what is dropped is a dead connection and not a slow answer.
const REFRESH_LIMIT_MS = 90000;
// How often a refresh that is out looks for a newer token saved by another tab, and how many tokens
// it tries in all.
const REFRESH_CHECK_MS = 5000;
const REFRESH_MAX_TRIES = 3;
let accessToken: string | null = null;
// Whose session this is, from the first moment the user is on screen.
let accountId: string | null = null;

/** Told what the server said about the session, every time it is refreshed. */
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

// Share one in-flight refresh between everyone who needs it (refresh tokens are single-use).
let refreshing: Promise<RestoreResult> | null = null;
// Counts sign outs, so a refresh that was in flight does not bring the session back.
let signOuts = 0;

/**
 * Authenticated request: on 401, or with no access token yet (the app opened with the kept user), it
 * refreshes the session once and then sends it. A read gives up on a slow refresh; a change waits for
 * it to end, because failing would undo on screen something the user did.
 * Only a refresh the server rejects ends the session; a network failure just fails this request.
 */
async function authed<T>(path: string, init: RequestInit = {}): Promise<T> {
  const account = accountId;
  if (accessToken) {
    try {
      return await request<T>(path, init, true);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
    }
  }
  const isRead = !init.method || init.method === 'GET';
  const result = await (isRead ? api.restore() : sharedRefresh());
  if (result.kind === 'unreachable') throw new ApiError('network_error', 0);
  if (result.kind === 'none') throw new ApiError('unauthorized', 401);
  // Another tab changed the account: what the previous one asked for must not be done as this one.
  if (account && account !== result.session.user.id) throw new ApiError('account_changed', 401);
  return request<T>(path, init, true);
}

const json = (body: unknown) => JSON.stringify(body);

// Browsers may keep GET responses in their HTTP cache; API data is per user and must never come
// back stale. Not on native: React Native's fetch polyfill rewrites the URL for "no-store".
const NO_HTTP_CACHE: RequestInit = Platform.OS === 'web' ? { cache: 'no-store' } : {};

async function request<T>(path: string, init: RequestInit = {}, auth = false): Promise<T> {
  // Only declare JSON when there is a body: an empty JSON body is rejected by the server.
  const headers: Record<string, string> = {
    ...(init.body ? { 'content-type': 'application/json' } : {}),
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
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? 'unknown_error', res.status);
  return body as T;
}

async function persist(session: Session): Promise<Session> {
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

/** The refresh in flight, or a new one: never two at once. Tells the listener how it ended. */
function sharedRefresh(): Promise<RestoreResult> {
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
}

async function refreshSession(tries = 1): Promise<RestoreResult> {
  const startedAt = signOuts;
  const refreshToken = await storage.get(REFRESH_KEY);
  if (!refreshToken) {
    await forgetKept();
    return { kind: 'none' };
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REFRESH_LIMIT_MS);
  // Another tab may have saved a newer token while this one waits: that one is good now.
  const canRetry = async () => {
    if (startedAt !== signOuts || tries >= REFRESH_MAX_TRIES) return false;
    return refreshRejected(refreshToken, await storage.get(REFRESH_KEY)) === 'retry';
  };
  const check = setInterval(async () => {
    if (await canRetry()) abort.abort();
  }, REFRESH_CHECK_MS);
  try {
    const session = await request<Session>('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
      signal: abort.signal,
    });
    // The connection dropped halfway through the answer.
    if (!session.refreshToken) throw new ApiError('network_error', 0);
    if (startedAt !== signOuts) {
      revoke(session.refreshToken);
      return { kind: 'unreachable' };
    }
    // Another tab signed out, or into another account, while this was on its way: that wins.
    const stored = await storage.get(REFRESH_KEY);
    const owner = await readKeptUser(stored);
    if (!stored || (owner && owner.id !== session.user.id)) {
      revoke(session.refreshToken);
      return (await canRetry()) ? refreshSession(tries + 1) : { kind: 'none' };
    }
    return { kind: 'restored', session: await persist(session) };
  } catch (e) {
    // Signed out here meanwhile: whatever it says is about a session that is already over.
    if (startedAt !== signOuts) return { kind: 'unreachable' };
    if (await canRetry()) return refreshSession(tries + 1);
    // The server said no (expired, revoked, malformed): the session is over, drop the token.
    // 408/429 are "try again later", like a network failure.
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
      const stored = await storage.get(REFRESH_KEY);
      // Never delete a newer token another tab saved: only the one that was rejected.
      if (stored === refreshToken) {
        await storage.remove(REFRESH_KEY);
        await forgetKept();
      }
      // A newer token is saved, so the session is not over: the next request tries it.
      return { kind: stored && stored !== refreshToken ? 'unreachable' : 'none' };
    }
    // Network failure, 5xx, rate limit…: we just couldn't ask. Keep the token.
    return { kind: 'unreachable' };
  } finally {
    clearTimeout(timer);
    clearInterval(check);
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

  /** Resumes the session from the stored refresh token, or says "unreachable" if it takes too long. */
  async restore(): Promise<RestoreResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<RestoreResult>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'unreachable' }), REFRESH_WAIT_MS);
    });
    return Promise.race([sharedRefresh(), late]).finally(() => clearTimeout(timer));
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

  lists: () => authed<ListSummary[]>('/lists'),
  createList: (householdId: string, name: string) =>
    authed<{ id: string }>('/lists', { method: 'POST', body: json({ householdId, name }) }),
  list: (id: string) => authed<ListDetail>(`/lists/${id}`),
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
    signOuts++;
    accessToken = null;
    accountId = null;
    await storage.remove(REFRESH_KEY);
    await forgetKept();
    // Not awaited: with no network the user must still get out at once.
    if (refreshToken) revoke(refreshToken);
  },
};
