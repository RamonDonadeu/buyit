import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, type ProductHit } from '@/lib/api';
import { resourceData } from '@/lib/machines/resource';
import type { Candidate, Row } from '@/lib/machines/review';
import { useResource } from '@/lib/use-resource';
import { EmptyState } from './empty-state';
import { LoadFailed, Loading } from './loading';
import { ProductSummary } from './review-row';
import { SearchBox } from './search-box';
import { Txt } from './text';
import { colors, fonts, radius, shadow } from './theme';

/** What the picker needs of an ingredient line. */
type PickerRow = Pick<Row, 'product' | 'suggestion'>;

/**
 * Full-screen choice of the product for one ingredient line: the suggested alternatives, a search
 * over every supermarket, or no product at all.
 */
export function ProductPicker({
  householdId,
  row,
  onPick,
  onClose,
}: {
  householdId: string;
  /** The line being changed; null keeps the picker closed. */
  row: PickerRow | null;
  onPick: (pick: Candidate | 'text') => void;
  onClose: () => void;
}) {
  return (
    <Modal visible={!!row} animationType="slide" onRequestClose={onClose}>
      {row && <Picker householdId={householdId} row={row} onPick={onPick} onClose={onClose} />}
    </Modal>
  );
}

function Picker({
  householdId,
  row,
  onPick,
  onClose,
}: {
  householdId: string;
  row: PickerRow;
  onPick: (pick: Candidate | 'text') => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const [search, retry] = useResource(
    async () => ({
      query,
      hits: query ? (await api.searchProducts({ q: query, stores: [], offset: 0, limit: 30 })).items : [],
    }),
    [query],
  );
  const found = resourceData(search);
  const current = found?.query === query ? found.hits : null;

  const [pricing, setPricing] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const { suggestion } = row;
  // A product found by searching has to be priced for this amount first.
  const choose = async (hit: ProductHit) => {
    if (pricing) return;
    setPricing(hit.id);
    setFailed(false);
    try {
      const [line] = (
        await api.matchIngredients(
          householdId,
          [{ name: suggestion.name, unit: suggestion.unit, quantity: suggestion.quantity ?? undefined, productId: hit.id }],
          false,
        )
      ).items;
      if (!alive.current) return;
      if (line.product?.id === hit.id) onPick(line.product);
      else setFailed(true);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setPricing(null);
    }
  };

  const options = [row.product, suggestion.product, ...suggestion.alternatives].filter(
    (c, i, all): c is Candidate => !!c && all.findIndex((o) => o?.id === c.id) === i,
  );
  const data: (Candidate | ProductHit)[] = query ? (current ?? []) : options;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Txt variant="title" style={{ flex: 1 }} numberOfLines={2}>
          Producto para «{suggestion.name}»
        </Txt>
        <Pressable onPress={onClose} style={styles.close} accessibilityRole="button" accessibilityLabel="Cerrar">
          <Ionicons name="close" size={26} color={colors.text} />
        </Pressable>
      </View>
      <SearchBox value={text} onChange={setText} placeholder="Buscar otro producto" />
      {failed && (
        <Txt style={styles.error} accessibilityLiveRegion="polite">
          No se pudo elegir ese producto. Inténtalo de nuevo.
        </Txt>
      )}
      <FlatList
        data={data}
        keyExtractor={(p) => p.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={[styles.list, { paddingBottom: 16 + insets.bottom }]}
        ListHeaderComponent={
          <Pressable
            onPress={() => onPick('text')}
            style={({ pressed }) => [styles.option, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
          >
            <View style={styles.textIcon}>
              <Ionicons name="text" size={22} color={colors.primary} />
            </View>
            <Txt style={styles.textLabel}>Añadir como texto, sin producto</Txt>
          </Pressable>
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => ('packages' in item ? onPick(item) : choose(item))}
            style={({ pressed }) => [styles.option, pressed && { opacity: 0.7 }, item.id === row.product?.id && styles.selected]}
            accessibilityRole="button"
          >
            <View style={{ flex: 1 }}>
              <ProductSummary product={'packages' in item ? item : { ...item, packages: 1, calculated: false }} />
            </View>
            {pricing === item.id && <ActivityIndicator color={colors.primary} />}
          </Pressable>
        )}
        ListEmptyComponent={
          query ? (
            current ? (
              <EmptyState icon="search-outline" title="Sin resultados" text="Prueba con otras palabras." />
            ) : search.status === 'failed' || (search.status === 'ready' && found?.query !== query) ? (
              <LoadFailed what="la búsqueda" onRetry={retry} />
            ) : (
              <Loading />
            )
          ) : (
            <EmptyState icon="search-outline" title="Sin sugerencias" text="Busca el producto o añádelo como texto." />
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 6, paddingTop: 8 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 64,
    padding: 10,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderColor: colors.surface,
    backgroundColor: colors.surface,
    ...shadow,
  },
  selected: { borderColor: colors.primary },
  textIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.sm,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textLabel: { flex: 1, fontFamily: fonts.bold, fontSize: 14 },
  error: { paddingHorizontal: 16, fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
});
