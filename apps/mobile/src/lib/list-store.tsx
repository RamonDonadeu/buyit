import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { useToast } from '@/ui/toast';
import { api, ApiError, type ListItem, type ListSummary, type ProductHit } from './api';
import { useAuth } from './auth';
import { ACTIVE_KEY, keepList, readKeptList } from './kept';
import { snapshot } from './machines/kept';
import { isKnown, listLoadReducer, type ListLoad } from './machines/list-load';
import { storage } from './storage';

const POLL_ITEMS_MS = 4000;
const POLL_LISTS_MS = 20000;

interface ListStore {
  /** The user's lists: see machines/list-load.ts. */
  status: ListLoad;
  /** The items of the active list. */
  itemsStatus: ListLoad;
  /** True once the lists are known, from the server or kept on the device. */
  ready: boolean;
  /** Load the lists and the items again after a failure. */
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
 * but poll results are ignored while local changes are still in flight.
 */
export function ListStoreProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const { user, status: session } = useAuth();
  const userId = user?.id ?? '';
  const [status, dispatchLists] = useReducer(listLoadReducer, 'loading');
  const [itemsStatus, dispatchItems] = useReducer(listLoadReducer, 'loading');
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [items, setItems] = useState<ListItem[]>([]);

  const activeRef = useRef<string | null>(null);
  const itemsRef = useRef<ListItem[]>([]);
  itemsRef.current = items;
  // What the server last said, without local changes: the only thing kept on the device.
  const server = useRef<{ lists: ListSummary[]; detail: { id: string; items: ListItem[] } | null }>({ lists: [], detail: null });
  const keep = useCallback(() => keepList(userId, snapshot(server.current.lists, server.current.detail)), [userId]);

  // Changes made before the server confirms the session wait here, and are sent when it does. If it
  // turns out to be over, or another account's, this provider unmounts and they are never sent.
  const [confirmed] = useState(() => {
    let open = () => {};
    const promise = new Promise<void>((resolve) => (open = resolve));
    return { promise, open };
  });
  useEffect(() => {
    if (session === 'signedIn') confirmed.open();
  }, [session, confirmed]);
  const queue = useRef<Promise<void>>(confirmed.promise);
  const pending = useRef(0);
  const seq = useRef(0);
  const realIds = useRef(new Map<string, string>());
  const rid = (id: string) => realIds.current.get(id) ?? id;

  const loadItems = useCallback(async () => {
    const listId = activeRef.current;
    if (!listId) return;
    const startSeq = seq.current;
    const detail = await api.list(listId).catch((e) => {
      // Gone (404): not a failure, the next load of the lists picks another one.
      const gone = e instanceof ApiError && e.status === 404;
      if (!gone && activeRef.current === listId) dispatchItems({ type: 'FAILED' });
      throw e;
    });
    // Drop stale responses: a local change happened meanwhile, or the user switched lists.
    if (pending.current > 0 || seq.current !== startSeq || activeRef.current !== listId) return;
    setItems(detail.items);
    dispatchItems({ type: 'LOADED' });
    server.current.detail = detail;
    keep();
  }, [keep]);

  const activate = useCallback(
    (id: string) => {
      // Already on screen, maybe with changes on their way: just refresh it.
      if (id === activeRef.current) return void loadItems().catch(() => {});
      activeRef.current = id;
      setActiveId(id);
      // Going back to the last list the server sent, which may be all there is offline.
      const last = pending.current === 0 && server.current.detail?.id === id ? server.current.detail.items : null;
      setItems(last ?? []);
      dispatchItems({ type: 'RESET' });
      if (last) dispatchItems({ type: 'KEPT' });
      storage.set(ACTIVE_KEY, id).catch(() => {});
      loadItems().catch(() => {});
    },
    [loadItems],
  );

  const showLists = useCallback(
    (all: ListSummary[]) => {
      setLists(all);
      server.current.lists = all;
      keep();
    },
    [keep],
  );

  const loadLists = useCallback(async () => {
    let all = await api.lists();
    if (all.length === 0) {
      // First run: give the user a list to start with.
      const [home] = await api.households();
      if (home) await api.createList(home.id, 'Mi compra');
      all = await api.lists();
    }
    showLists(all);
    if (!activeRef.current || !all.some((l) => l.id === activeRef.current)) {
      const saved = await storage.get(ACTIVE_KEY);
      const pick = all.find((l) => l.id === saved) ?? all[0];
      if (pick) activate(pick.id);
    }
    dispatchLists({ type: 'LOADED' });
  }, [activate, showLists]);

  const loadListsOrFail = useCallback(() => loadLists().catch(() => dispatchLists({ type: 'FAILED' })), [loadLists]);

  const loadAll = useCallback(() => {
    loadListsOrFail();
    loadItems().catch(() => {});
  }, [loadListsOrFail, loadItems]);

  const retryLoad = useCallback(() => {
    dispatchLists({ type: 'RETRY' });
    dispatchItems({ type: 'RETRY' });
    loadAll();
  }, [loadAll]);

  // Back online: the items are asked for every few seconds and confirm the session, but the lists
  // would wait for their own, slower turn.
  useEffect(() => {
    if (session === 'signedIn' && status === 'stale') loadListsOrFail();
  }, [session, status, loadListsOrFail]);

  // Show what the device kept, then ask the server: in this order, so the copy never covers its answer.
  useEffect(() => {
    readKeptList(userId).then((opened) => {
      if (opened) {
        server.current = { lists: opened.kept.lists, detail: { id: opened.kept.listId, items: opened.kept.items } };
        activeRef.current = opened.activeId;
        setLists(opened.kept.lists);
        setActiveId(opened.activeId);
        dispatchLists({ type: 'KEPT' });
        if (opened.items) {
          setItems(opened.items);
          dispatchItems({ type: 'KEPT' });
        }
      }
      loadAll();
    });
  }, [userId, loadAll]);

  useEffect(() => {
    const a = setInterval(() => loadItems().catch(() => {}), POLL_ITEMS_MS);
    const b = setInterval(loadListsOrFail, POLL_LISTS_MS);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [loadListsOrFail, loadItems]);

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
          if (pending.current === 0) loadItems().catch(() => {});
        });
    },
    [loadItems, toast],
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
      showLists(await api.lists());
      activate(id);
    },
    [lists, activate, showLists],
  );

  const deleteList = useCallback(
    async (id: string) => {
      const name = lists.find((l) => l.id === id)?.name ?? 'La lista';
      await api.deleteList(id);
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
    itemsStatus,
    ready: isKnown(status),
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
