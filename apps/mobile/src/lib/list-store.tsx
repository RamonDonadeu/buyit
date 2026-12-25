import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { useToast } from '@/ui/toast';
import { api, type ListItem, type ListSummary, type ProductHit } from './api';
import { createPoller } from './poller';
import { storage } from './storage';

const ACTIVE_KEY = 'activeList';
const POLL_ITEMS_MS = 4000;
const POLL_LISTS_MS = 20000;

/**
 * Loading the user's lists:  loading ──ok──▶ ready      loading ──error──▶ failed ──retry / next poll ok──▶ ready
 * Once ready, a failed background poll keeps the lists on screen (it never goes back to failed).
 */
export type ListsStatus = 'loading' | 'ready' | 'failed';

interface ListStore {
  status: ListsStatus;
  /** True once the lists have loaded (same as status === 'ready'). */
  ready: boolean;
  /** From "failed": load the lists again. */
  retryLoad: () => void;
  lists: ListSummary[];
  activeId: string | null;
  activeName: string;
  items: ListItem[];
  /** productId → item on the active list, for showing quantities in search results. */
  byProduct: Map<string, ListItem>;
  setActive: (id: string) => void;
  createList: (name: string) => Promise<void>;
  deleteList: (id: string) => Promise<void>;
  setProductQty: (p: ProductHit, qty: number) => void;
  setQty: (itemId: string, qty: number) => void;
  toggle: (itemId: string) => void;
  addText: (name: string) => void;
  clearChecked: () => void;
  /** Put everything already bought back on the list ("lo de siempre"). */
  uncheckAll: () => void;
}

const Ctx = createContext<ListStore | null>(null);
let tmpCounter = 0;

/**
 * Shared state for the active shopping list, used by both the Lista and Buscar tabs.
 * Every change is applied locally first (instant UI), then sent to the API through a
 * serial queue so requests never reorder. Polling keeps it in sync with other members,
 * but only from a request that began with no local change in flight and saw none begin.
 */
export function ListStoreProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [status, setStatus] = useState<ListsStatus>('loading');
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [items, setItems] = useState<ListItem[]>([]);

  const activeRef = useRef<string | null>(null);
  const itemsRef = useRef<ListItem[]>([]);
  itemsRef.current = items;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const seq = useRef(0);
  /** Lists created or deleted here: an answer asked for before one of them is stale. */
  const listChanges = useRef(0);
  const realIds = useRef(new Map<string, string>());
  const rid = (id: string) => realIds.current.get(id) ?? id;

  const loadItems = useCallback(async (signal: AbortSignal) => {
    const listId = activeRef.current;
    // A read sent next to a change may miss it; the queue refreshes when it empties.
    if (!listId || pending.current > 0) return false;
    const startSeq = seq.current;
    const detail = await api.list(listId, signal);
    // Drop stale responses: a local change happened meanwhile, or the user switched lists.
    if (signal.aborted || pending.current > 0 || seq.current !== startSeq || activeRef.current !== listId) return;
    setItems(detail.items);
  }, []);
  const itemsPoll = useMemo(() => createPoller(loadItems, POLL_ITEMS_MS), [loadItems]);

  const activate = useCallback(
    (id: string) => {
      activeRef.current = id;
      setActiveId(id);
      setItems([]);
      storage.set(ACTIVE_KEY, id).catch(() => {});
      itemsPoll.refresh();
    },
    [itemsPoll],
  );

  const loadLists = useCallback(async (signal?: AbortSignal) => {
    const startChanges = listChanges.current;
    let all = await api.lists(signal);
    if (all.length === 0) {
      // First run: give the user a list to start with.
      const [home] = await api.households();
      if (home) await api.createList(home.id, 'Mi compra');
      all = await api.lists(signal);
    }
    if (signal?.aborted || listChanges.current !== startChanges) return;
    setLists(all);
    if (!activeRef.current || !all.some((l) => l.id === activeRef.current)) {
      const saved = await storage.get(ACTIVE_KEY);
      const pick = all.find((l) => l.id === saved) ?? all[0];
      if (pick) activate(pick.id);
    }
    setStatus('ready');
  }, [activate]);

  // A failure only shows when nothing has loaded yet; later poll failures keep the lists on screen.
  const listsPoll = useMemo(
    () => createPoller(loadLists, POLL_LISTS_MS, () => setStatus((s) => (s === 'ready' ? s : 'failed'))),
    [loadLists],
  );

  const retryLoad = useCallback(() => {
    setStatus('loading');
    listsPoll.refresh();
  }, [listsPoll]);

  useEffect(() => {
    const polls = [listsPoll, itemsPoll];
    // "inactive" (iOS: a call, the app switcher) still shows the app.
    let hidden = AppState.currentState === 'background';
    const stops = polls.map((p) => p.start(hidden));
    const app = AppState.addEventListener('change', (next) => {
      if ((next === 'background') === hidden) return;
      hidden = !hidden;
      polls.forEach((p) => p.setHidden(hidden));
    });
    return () => {
      app.remove();
      stops.forEach((stop) => stop());
    };
  }, [listsPoll, itemsPoll]);

  const enqueue = useCallback(
    (op: () => Promise<unknown>) => {
      seq.current++;
      pending.current++;
      queue.current = queue.current
        .then(op)
        .then(() => undefined)
        .catch(() => toast('No se pudo guardar el cambio', 'alert-circle'))
        .finally(() => {
          pending.current--;
          if (pending.current === 0) itemsPoll.refresh();
        });
    },
    [itemsPoll, toast],
  );

  const setQty = useCallback(
    (itemId: string, qty: number) => {
      setItems((prev) =>
        qty <= 0 ? prev.filter((i) => i.id !== itemId) : prev.map((i) => (i.id === itemId ? { ...i, quantity: qty } : i)),
      );
      enqueue(() => (qty <= 0 ? api.deleteItem(rid(itemId)) : api.updateItem(rid(itemId), { quantity: qty })));
    },
    [enqueue],
  );

  const activeName = lists.find((l) => l.id === activeId)?.name ?? '';

  const setProductQty = useCallback(
    (p: ProductHit, qty: number) => {
      const listId = activeRef.current;
      if (!listId) return;
      const existing = itemsRef.current.find((i) => i.product?.id === p.id);
      if (existing) return setQty(existing.id, qty);
      if (qty <= 0) return;
      const tmp = `tmp-${++tmpCounter}`;
      const item: ListItem = {
        id: tmp,
        name: p.name,
        quantity: qty,
        checked: false,
        product: { id: p.id, thumbnail: p.thumbnail, packaging: p.packaging, price: p.price },
      };
      setItems((prev) => [item, ...prev]);
      enqueue(async () => {
        const res = await api.addItem(listId, { productId: p.id, quantity: qty });
        realIds.current.set(tmp, res.id);
      });
      toast(`${p.name} → ${activeName || 'tu lista'}`, 'cart');
    },
    [enqueue, setQty, toast, activeName],
  );

  const toggle = useCallback(
    (itemId: string) => {
      const item = itemsRef.current.find((i) => i.id === itemId);
      if (!item) return;
      const checked = !item.checked;
      setItems((prev) => prev.map((i) => (i.id === itemId ? { ...i, checked } : i)));
      enqueue(() => api.updateItem(rid(itemId), { checked }));
    },
    [enqueue],
  );

  const addText = useCallback(
    (name: string) => {
      const listId = activeRef.current;
      if (!listId || !name.trim()) return;
      const tmp = `tmp-${++tmpCounter}`;
      setItems((prev) => [{ id: tmp, name: name.trim(), quantity: 1, checked: false, product: null }, ...prev]);
      enqueue(async () => {
        const res = await api.addItem(listId, { name: name.trim() });
        realIds.current.set(tmp, res.id);
      });
    },
    [enqueue],
  );

  const clearChecked = useCallback(() => {
    const listId = activeRef.current;
    if (!listId) return;
    setItems((prev) => prev.filter((i) => !i.checked));
    enqueue(() => api.clearChecked(listId));
  }, [enqueue]);

  const uncheckAll = useCallback(() => {
    const listId = activeRef.current;
    if (!listId) return;
    const n = itemsRef.current.filter((i) => i.checked).length;
    if (n === 0) return;
    setItems((prev) => prev.map((i) => (i.checked ? { ...i, checked: false } : i)));
    enqueue(() => api.uncheckAll(listId));
    toast(n === 1 ? '1 producto vuelve a la lista' : `${n} productos vuelven a la lista`, 'refresh');
  }, [enqueue, toast]);

  const createList = useCallback(
    async (name: string) => {
      const current = lists.find((l) => l.id === activeRef.current);
      const householdId = current?.householdId ?? (await api.households())[0]?.id;
      if (!householdId) return;
      const { id } = await api.createList(householdId, name);
      listChanges.current++;
      setLists(await api.lists());
      activate(id);
    },
    [lists, activate],
  );

  const deleteList = useCallback(
    async (id: string) => {
      const name = lists.find((l) => l.id === id)?.name ?? 'La lista';
      await api.deleteList(id);
      listChanges.current++;
      // If it was the active one, loadLists picks another (or creates "Mi compra" if none is left).
      if (activeRef.current === id) activeRef.current = null;
      await loadLists();
      toast(`${name} eliminada`, 'trash');
    },
    [lists, loadLists, toast],
  );

  const byProduct = useMemo(() => {
    const m = new Map<string, ListItem>();
    for (const i of items) if (i.product) m.set(i.product.id, i);
    return m;
  }, [items]);

  const value: ListStore = {
    status,
    ready: status === 'ready',
    retryLoad,
    lists,
    activeId,
    activeName,
    items,
    byProduct,
    setActive: activate,
    createList,
    deleteList,
    setProductQty,
    setQty,
    toggle,
    addText,
    clearChecked,
    uncheckAll,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useListStore() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useListStore must be used inside ListStoreProvider');
  return ctx;
}
