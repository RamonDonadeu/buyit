import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useReducer, useRef, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native';
import { api, type ProductHit } from '@/lib/api';
import { useFavorites } from '@/lib/favorites';
import { useListStore } from '@/lib/list-store';
import { initialPaged, offsetToLoad, pagedReducer } from '@/lib/machines/paged-list';
import { useSettings } from '@/lib/settings';
import { EmptyState } from './empty-state';
import { ProductRow } from './product-row';
import { RetryButton } from './retry-button';
import { Txt } from './text';
import { colors, fonts } from './theme';

const PAGE = 30;

type Row = { kind: 'header'; key: string; title: string; fav: boolean } | { kind: 'product'; key: string; product: ProductHit };

interface Props {
  q: string;
  stores: string[];
  favoritesOnly?: boolean;
  /** Only discounted products, grouped by store. */
  offersOnly?: boolean;
  /** Shared category filter (Categorías screen). */
  cat1?: string;
  cat2?: string;
  /** Change it to force a reload (e.g. when the screen regains focus). */
  reloadKey?: number;
  /** Label each product with its store (only useful when there is more than one store). */
  showStore?: boolean;
  /** Bottom safe area inset, for screens where no tab bar sits under the list. */
  bottomInset?: number;
  empty: ReactElement;
}

/**
 * Paged product list (30 at a time, more on scroll): by relevance when searching, A→Z otherwise,
 * with the user's favorites first.
 * Loading, end-of-list and errors follow the explicit machine in lib/machines/paged-list.ts.
 */
export function ProductFeed({ q, stores, favoritesOnly = false, offersOnly = false, cat1, cat2, reloadKey = 0, showStore = false, bottomInset = 0, empty }: Props) {
  const { byProduct, setProductQty } = useListStore();
  const favs = useFavorites();
  const { settings } = useSettings();
  const diet = settings.diet === 'none' ? undefined : settings.diet;
  const [feed, dispatch] = useReducer(pagedReducer<ProductHit>, undefined, () => initialPaged<ProductHit>());
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const req = useRef(0);
  const storesKey = stores.join(',');

  // The current search; read at request time so "load more" always matches the visible results.
  const params = { q: q.trim(), stores, favorites: favoritesOnly, offers: offersOnly, cat1, cat2, diet };
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const load = useCallback((kind: 'reset' | 'more' | 'retry', offset: number) => {
    const requestId = ++req.current;
    dispatch({ type: kind === 'reset' ? 'RESET' : kind === 'more' ? 'LOAD_MORE' : 'RETRY', requestId });
    api
      .searchProducts({ ...paramsRef.current, offset, limit: PAGE })
      .then((page) => dispatch({ type: 'PAGE', requestId, items: page.items, nextOffset: page.nextOffset }))
      .catch(() => dispatch({ type: 'FAIL', requestId }));
  }, []);

  const loadMore = useCallback(() => {
    const offset = offsetToLoad(feedRef.current, 'more');
    if (offset != null) load('more', offset);
  }, [load]);

  const retry = useCallback(() => {
    const offset = offsetToLoad(feedRef.current, 'retry');
    if (offset != null) load('retry', offset);
  }, [load]);

  // New search whenever the criteria change (debounced while typing).
  useEffect(() => {
    const t = setTimeout(() => load('reset', 0), 250);
    return () => clearTimeout(t);
  }, [load, q, storesKey, favoritesOnly, offersOnly, cat1, cat2, diet, reloadKey]);

  const results = feed.items;
  const loading = feed.phase === 'loadingFirst' || feed.phase === 'loadingMore';

  // The API sends results already ordered. Headers only where the order has sections:
  // offers (by store), and favorites (always first, with or without search text) followed by the rest.
  const rows = useMemo(() => {
    const hasFavs = !favoritesOnly && !offersOnly && results.some((p) => p.isFavorite);
    const rest = q.trim() ? 'Resto de resultados' : 'Todos los productos';
    const out: Row[] = [];
    let current: string | null = null;
    for (const p of results) {
      const fav = hasFavs && p.isFavorite;
      const title = offersOnly ? `Ofertas en ${p.storeName}` : hasFavs ? (fav ? 'Tus favoritos' : rest) : null;
      if (title && title !== current) {
        current = title;
        out.push({ kind: 'header', key: `h-${title}-${out.length}`, title, fav });
      }
      out.push({ kind: 'product', key: p.id, product: p });
    }
    return out;
  }, [results, favoritesOnly, offersOnly, q]);

  const sticky = useMemo(() => rows.flatMap((r, i) => (r.kind === 'header' ? [i] : [])), [rows]);
  const multiStore = showStore && stores.length !== 1;

  return (
    <FlatList
      // A web scrollbar would narrow the list and shift it left of the search header.
      showsVerticalScrollIndicator={false}
      key={feed.generation}
      data={rows}
      keyExtractor={(r) => r.key}
      stickyHeaderIndices={sticky}
      contentContainerStyle={[styles.list, { paddingBottom: 24 + bottomInset }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onEndReached={loadMore}
      onEndReachedThreshold={0.6}
      renderItem={({ item }) =>
        item.kind === 'header' ? (
          <View style={styles.header}>
            {item.fav && <Ionicons name="star" size={14} color={colors.accent} />}
            <Txt style={[styles.headerText, item.fav && { color: colors.accent }]} numberOfLines={1}>
              {item.title.toUpperCase()}
            </Txt>
          </View>
        ) : (
          <View style={styles.item}>
            <ProductRow
              product={item.product}
              inList={byProduct.get(item.product.id)}
              isFavorite={favs.ids.has(item.product.id)}
              showStore={multiStore}
              onQty={setProductQty}
              onToggleFavorite={favs.toggle}
            />
          </View>
        )
      }
      ListEmptyComponent={
        feed.phase === 'failed' ? (
          <EmptyState icon="cloud-offline-outline" title="No se pudieron cargar los productos" text="Revisa tu conexión e inténtalo de nuevo.">
            <RetryButton onPress={retry} />
          </EmptyState>
        ) : loading ? undefined : (
          empty
        )
      }
      ListFooterComponent={
        loading ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
        ) : feed.phase === 'failed' && results.length > 0 ? (
          <View style={styles.moreError}>
            <Txt variant="caption">No se pudieron cargar más productos.</Txt>
            <RetryButton onPress={retry} />
          </View>
        ) : feed.phase === 'exhausted' && results.length > 0 ? (
          <Txt variant="caption" style={styles.end}>
            No hay más productos
          </Txt>
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  moreError: { alignItems: 'center', gap: 8, marginVertical: 20 },
  list: { paddingHorizontal: 16, paddingTop: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 14,
    paddingBottom: 8,
    backgroundColor: colors.bg,
  },
  headerText: { fontFamily: fonts.black, fontSize: 12, letterSpacing: 0.6, color: colors.muted, flex: 1 },
  item: { marginBottom: 10 },
  end: { textAlign: 'center', marginVertical: 20 },
});
