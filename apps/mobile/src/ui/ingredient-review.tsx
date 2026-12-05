import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, api } from '@/lib/api';
import { useListStore } from '@/lib/list-store';
import { resourceData } from '@/lib/machines/resource';
import {
  batchFor,
  buildRows,
  editRow,
  estimatedTotal,
  matchInputs,
  reviewed,
  sendReducer,
  withoutPackageEdits,
  type Batch,
  type Edit,
  type Edits,
  type Suggestion,
  type Wanted,
} from '@/lib/machines/review';
import { useResource } from '@/lib/use-resource';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { LoadFailed, Loading } from './loading';
import { ProductPicker } from './product-picker';
import { RetryButton } from './retry-button';
import { ReviewRow } from './review-row';
import { Chip } from './store-filter';
import { Txt } from './text';
import { useToast } from './toast';
import { colors, euro, fonts } from './theme';

/**
 * The review before ingredients go to a list: a product and a number of packs per ingredient, which
 * the user can change, and one confirmation that adds everything.
 */
export function IngredientReview({
  householdId,
  wanted,
  controls,
  home = '/recetas',
}: {
  householdId: string;
  /** The ingredients to buy, already scaled; repeated ones are added up. */
  wanted: Wanted[];
  /** What decides the amounts (diners, days), shown above the lines. */
  controls?: ReactNode;
  /** Where to go afterwards when there is no screen to go back to. */
  home?: '/recetas' | '/menu';
}) {
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const store = useListStore();
  const lists = store.lists.filter((l) => l.householdId === householdId);
  const [chosenList, setChosenList] = useState<string | null>(null);
  const target = lists.find((l) => l.id === (chosenList ?? store.activeId)) ?? lists[0] ?? null;

  const [edits, setEdits] = useState<Edits>({});
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const previous = useRef<Suggestion[]>([]);
  const amounts = JSON.stringify(wanted);

  const [matched, rematch] = useResource(async () => {
    const inputs = matchInputs(wanted, previous.current, editsRef.current);
    const items = inputs.length ? (await api.matchIngredients(householdId, inputs, true)).items : [];
    previous.current = items;
    return { amounts, items };
  }, [amounts]);
  const [onList, reloadList] = useResource(
    async () => (target ? (await api.list(target.id)).items : []),
    [target?.id],
  );

  const firstAmounts = useRef(amounts);
  useEffect(() => {
    if (firstAmounts.current === amounts) return;
    firstAmounts.current = amounts;
    setEdits(withoutPackageEdits);
  }, [amounts]);

  const suggestions = resourceData(matched);
  const items = resourceData(onList);
  // Amounts on screen that no longer match what was asked must not be confirmed.
  const stale = !!suggestions && suggestions.amounts !== amounts;
  const refreshFailed = stale && matched.status === 'ready';

  const rows = useMemo(
    () => (suggestions && items ? buildRows(suggestions.items, edits, items) : null),
    [suggestions, edits, items],
  );

  const [send, dispatch] = useReducer(sendReducer, { status: 'idle' });
  const sending = useRef(false);
  const batch = useRef<Batch | null>(null);
  const [picking, setPicking] = useState<string | null>(null);

  const edit = useCallback((id: string, change: Edit) => {
    dispatch({ type: 'EDITED' });
    setEdits((all) => editRow(all, id, change));
  }, []);

  const content = rows ? reviewed(rows, edits) : null;
  const count = content?.items.length ?? 0;
  const nothing = !content || (count === 0 && content.choices.length === 0);

  const confirm = async () => {
    if (!content || !target || nothing || stale || sending.current) return;
    sending.current = true;
    dispatch({ type: 'SEND' });
    batch.current = batchFor(batch.current, content, () => Crypto.randomUUID());
    try {
      await api.sendIngredients(householdId, { listId: target.id, batchId: batch.current.id, ...content });
      dispatch({ type: 'SENT' });
      const { id, name } = target;
      const added = count === 0 ? 'Cambios guardados' : `${count} ${count === 1 ? 'producto' : 'productos'} → ${name}`;
      toast(added, 'cart', {
        label: 'Ver lista',
        onPress: () => {
          store.setActive(id);
          router.navigate('/');
        },
      });
      if (router.canGoBack()) router.back();
      else router.replace(home);
    } catch (e) {
      // The list or a product may be gone: refresh what the review shows.
      if (e instanceof ApiError && e.status === 404) {
        reloadList();
        rematch();
      }
      dispatch({ type: 'FAILED' });
    } finally {
      sending.current = false;
    }
  };

  if (!target) {
    if (store.status === 'failed') return <LoadFailed what="tus listas" onRetry={store.retryLoad} />;
    return store.ready ? (
      <EmptyState icon="cart-outline" title="Este grupo no tiene listas" text="Crea una lista en la pestaña Lista." />
    ) : (
      <Loading />
    );
  }

  if (!rows) {
    const failed = (!suggestions && matched.status === 'failed') || (!items && onList.status === 'failed');
    return (
      <View style={{ flex: 1 }}>
        <View style={styles.top}>{controls}</View>
        {failed ? (
          <LoadFailed
            what="los ingredientes"
            onRetry={() => {
              rematch();
              reloadList();
            }}
          />
        ) : (
          <Loading />
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.id}
        renderItem={({ item }) => <ReviewRow row={item} onEdit={edit} onChange={setPicking} />}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={styles.header}>
            {controls}
            {lists.length > 1 && (
              <View style={styles.targets}>
                <Txt variant="label">Lista de destino</Txt>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  {lists.map((l) => (
                    <Chip key={l.id} tall label={l.name} active={l.id === target.id} onPress={() => setChosenList(l.id)} />
                  ))}
                </ScrollView>
              </View>
            )}
          </View>
        }
        ListEmptyComponent={
          <EmptyState icon="restaurant-outline" title="No hay ingredientes" text="No hay nada que añadir a la lista." />
        }
      />

      {rows.length > 0 && (
        <View style={[styles.footer, { paddingBottom: 10 + insets.bottom }]}>
          {send.status === 'failed' && (
            <Txt style={styles.error} accessibilityLiveRegion="polite">
              No se pudo añadir. No se ha cambiado nada en la pantalla: inténtalo de nuevo.
            </Txt>
          )}
          {refreshFailed && (
            <View style={styles.refresh}>
              <Txt style={[styles.error, { flex: 1 }]}>No se pudieron recalcular las cantidades.</Txt>
              <RetryButton onPress={rematch} />
            </View>
          )}
          <View style={styles.total}>
            <Txt variant="caption">{stale && !refreshFailed ? 'Recalculando…' : 'Total estimado'}</Txt>
            <Txt style={styles.totalValue}>{euro(estimatedTotal(rows))}</Txt>
          </View>
          <Button
            icon="cart"
            label={
              send.status === 'failed'
                ? 'Reintentar'
                : count === 0 && !nothing
                  ? 'Guardar cambios'
                  : `Añadir ${count} a ${target.name}`
            }
            busy={send.status === 'sending' || send.status === 'sent'}
            disabled={nothing || stale}
            onPress={confirm}
          />
        </View>
      )}

      <ProductPicker
        householdId={householdId}
        row={rows.find((r) => r.id === picking) ?? null}
        onPick={(pick) => {
          if (picking) edit(picking, { pick, checked: true });
          setPicking(null);
        }}
        onClose={() => setPicking(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { padding: 16, width: '100%', maxWidth: 720, alignSelf: 'center' },
  list: { padding: 16, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center', flexGrow: 1 },
  header: { gap: 12 },
  targets: { gap: 6 },
  chips: { gap: 8 },
  footer: {
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 10,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  total: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  totalValue: { fontFamily: fonts.black, fontSize: 20 },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  error: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
});
