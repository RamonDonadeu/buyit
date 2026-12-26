import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useRouter, type Href } from 'expo-router';
import { memo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Platform, Pressable, ScrollView, SectionList, StyleSheet, View } from 'react-native';
import type { ListItem } from '@/lib/api';
import { keepKeyboard, useKeyboardOpen } from '@/lib/keyboard';
import { useListStore } from '@/lib/list-store';
import { isKnown } from '@/lib/machines/list-load';
import { useSettings } from '@/lib/settings';
import { ConfirmDialog } from '@/ui/confirm-dialog';
import { EmptyState } from '@/ui/empty-state';
import { RetryButton } from '@/ui/retry-button';
import { QtyStepper, tap } from '@/ui/qty-stepper';
import { StaleNotice } from '@/ui/stale-notice';
import { Txt } from '@/ui/text';
import { TextField } from '@/ui/text-field';
import { colors, euro, fonts, radius, shadow } from '@/ui/theme';

const lineTotal = (i: ListItem) => (i.product?.price ? Number(i.product.price) * i.quantity : 0);

/** Which confirmation dialog is open on the Lista screen. */
type ListDialog =
  | { kind: 'none' }
  | { kind: 'deleteList'; id: string; name: string }
  | { kind: 'bulk'; action: 'restore' | 'clear' };

export default function ListaScreen() {
  const router = useRouter();
  const store = useListStore();
  const { items, lists, activeId, status, itemsStatus } = store;
  const [quick, setQuick] = useState('');
  const [newName, setNewName] = useState<string | null>(null);
  // At most one confirmation is open at a time.
  const [dialog, setDialog] = useState<ListDialog>({ kind: 'none' });
  // Offline or not, a list whose items are not all here must not pass for the whole one.
  const partial = !isKnown(itemsStatus);
  const closeDialog = () => setDialog({ kind: 'none' });
  const { settings, setSetting } = useSettings();
  const typing = useKeyboardOpen();

  // "Devolver todo" / "Vaciar carrito": ask first unless the user ticked "No volver a mostrar esto".
  const runBulk = (action: 'restore' | 'clear') => {
    tap();
    if (action === 'restore') store.uncheckAll();
    else store.clearChecked();
  };
  const askBulk = (action: 'restore' | 'clear') => {
    if (!store.canActOnAll()) return;
    const ask = action === 'restore' ? settings.confirmUncheckAll : settings.confirmClearCart;
    if (ask) setDialog({ kind: 'bulk', action });
    else runBulk(action);
  };

  const toBuy = items.filter((i) => !i.checked);
  const inCart = items.filter((i) => i.checked);
  const totalToBuy = toBuy.reduce((s, i) => s + lineTotal(i), 0);
  const totalAll = items.reduce((s, i) => s + lineTotal(i), 0);

  const addQuick = () => {
    if (!quick.trim()) return;
    tap();
    store.addText(quick);
    setQuick('');
  };

  const createList = async () => {
    const name = newName?.trim();
    if (!name) return setNewName(null);
    setNewName(null);
    await store.createList(name).catch(() => {});
  };

  const bulkAction = dialog.kind === 'bulk' ? dialog.action : null;

  if (status === 'loading') return <ActivityIndicator color={colors.primary} style={{ marginTop: 48 }} />;
  if (status === 'failed') {
    return (
      <EmptyState icon="cloud-offline-outline" title="No se pudieron cargar tus listas" text="Revisa tu conexión e inténtalo de nuevo.">
        <RetryButton onPress={store.retryLoad} />
      </EmptyState>
    );
  }

  const count = (title: string, rows: ListItem[]) => (partial ? title : `${title} · ${rows.length}`);
  const sections = [
    ...(toBuy.length ? [{ key: 'buy', title: count('Por comprar', toBuy), data: toBuy }] : []),
    ...(inCart.length ? [{ key: 'cart', title: count('En el carrito', inCart), data: inCart }] : []),
  ];

  return (
    <View style={{ flex: 1 }}>
      <ConfirmDialog
        visible={dialog.kind === 'deleteList'}
        title={`¿Eliminar «${dialog.kind === 'deleteList' ? dialog.name : ''}»?`}
        message="Se borrará la lista y todos sus productos para todos los miembros de tu familia. No se puede deshacer."
        confirmLabel="Eliminar"
        destructive
        onCancel={closeDialog}
        onConfirm={async () => {
          if (dialog.kind !== 'deleteList') return;
          await store.deleteList(dialog.id).catch(() => {});
          closeDialog();
        }}
      />
      <ConfirmDialog
        visible={dialog.kind === 'bulk'}
        title={bulkAction === 'restore' ? '¿Devolver todo a la lista?' : '¿Vaciar el carrito?'}
        message={
          bulkAction === 'restore'
            ? `Los ${inCart.length} productos del carrito volverán a «Por comprar», con sus cantidades.`
            : `Se quitarán de la lista los ${inCart.length} productos ya comprados. No se puede deshacer.`
        }
        confirmLabel={bulkAction === 'restore' ? 'Devolver' : 'Vaciar'}
        destructive={bulkAction === 'clear'}
        dontAskAgain
        onCancel={closeDialog}
        onConfirm={(dontAsk) => {
          if (!bulkAction) return;
          if (dontAsk) setSetting(bulkAction === 'restore' ? 'confirmUncheckAll' : 'confirmClearCart', false);
          runBulk(bulkAction);
          closeDialog();
        }}
      />
      <View style={styles.top}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.lists}
        >
          {lists.map((l) => {
            const active = l.id === activeId;
            return (
              <Pressable
                key={l.id}
                onPress={() => store.setActive(l.id)}
                style={[styles.listChip, active && styles.listChipOn, active && { paddingRight: 6 }]}
              >
                <Txt style={[styles.listChipText, active && { color: colors.white }]}>{l.name}</Txt>
                {active && (
                  <Pressable
                    onPress={() => store.canActOnAll() && setDialog({ kind: 'deleteList', id: l.id, name: l.name })}
                    hitSlop={8}
                    style={styles.chipDelete}
                    accessibilityLabel={`Eliminar la lista ${l.name}`}
                  >
                    <Ionicons name="trash-outline" size={14} color={colors.white} />
                  </Pressable>
                )}
              </Pressable>
            );
          })}
          {newName === null ? (
            <Pressable onPress={() => setNewName('')} style={[styles.listChip, styles.newChip]}>
              <Ionicons name="add" size={16} color={colors.primary} />
              <Txt style={[styles.listChipText, { color: colors.primary }]}>Nueva lista</Txt>
            </Pressable>
          ) : (
            <TextField
              autoFocus
              value={newName}
              onChangeText={setNewName}
              onSubmitEditing={createList}
              onBlur={() => !newName.trim() && setNewName(null)}
              placeholder="Nombre"
              accessibilityLabel="Nombre de la lista nueva"
              returnKeyType="done"
              style={styles.newField}
              inputStyle={styles.newInput}
              trailing={
                <Pressable onPress={createList} style={styles.newOk} accessibilityRole="button" accessibilityLabel="Crear lista">
                  <Ionicons name="checkmark" size={16} color={colors.white} />
                </Pressable>
              }
            />
          )}
        </ScrollView>

        <View style={styles.quick}>
          <TextField
            style={styles.quickField}
            placeholder="Añade algo rápido: pan, pilas…"
            accessibilityLabel="Añadir algo rápido a la lista"
            value={quick}
            onChangeText={setQuick}
            onSubmitEditing={addQuick}
            returnKeyType="done"
          />
          <Pressable
            {...keepKeyboard}
            onPress={addQuick}
            style={({ pressed }) => [styles.quickBtn, !quick.trim() && { opacity: 0.4 }, pressed && { transform: [{ scale: 0.92 }] }]}
            accessibilityLabel="Añadir"
          >
            <Ionicons name="add" size={24} color={colors.white} />
          </Pressable>
          <Pressable onPress={() => router.navigate('/buscar' as Href)} style={styles.searchBtn} accessibilityLabel="Buscar productos">
            <Ionicons name="search" size={20} color={colors.primary} />
          </Pressable>
        </View>
        <StaleNotice />
      </View>

      <SectionList
        // A web scrollbar would narrow the list and shift it left of the header.
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        sections={sections}
        keyExtractor={(i) => i.id}
        contentContainerStyle={styles.content}
        stickySectionHeadersEnabled={false}
        renderSectionHeader={({ section }) => (
          <View>
            <View style={styles.sectionHead}>
              <Txt variant="caption" style={styles.sectionTitle}>
                {section.title.toUpperCase()}
              </Txt>
              {section.key === 'cart' && (
                <Pressable onPress={() => askBulk('clear')} hitSlop={8} accessibilityLabel="Quitar del carrito todo lo comprado">
                  <Txt style={styles.clear}>Vaciar carrito</Txt>
                </Pressable>
              )}
            </View>
            {section.key === 'cart' && (
              <Pressable
                onPress={() => askBulk('restore')}
                style={({ pressed }) => [styles.restore, pressed && { opacity: 0.7, transform: [{ scale: 0.98 }] }]}
              >
                <Ionicons name="refresh" size={18} color={colors.primary} />
                <Txt style={styles.restoreText}>Devolver todo a la lista</Txt>
              </Pressable>
            )}
          </View>
        )}
        renderItem={({ item }) => <Row item={item} onToggle={store.toggle} onQty={store.setQty} />}
        ListFooterComponent={
          partial && items.length > 0 ? (
            itemsStatus === 'loading' ? (
              <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
            ) : (
              <EmptyState
                icon="cloud-offline-outline"
                title="Faltan productos por cargar"
                text="Arriba solo ves lo que acabas de añadir. Revisa tu conexión e inténtalo de nuevo."
              >
                <RetryButton onPress={store.retryLoad} />
              </EmptyState>
            )
          ) : undefined
        }
        ListEmptyComponent={
          itemsStatus === 'loading' ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: 48 }} />
          ) : itemsStatus === 'failed' ? (
            <EmptyState icon="cloud-offline-outline" title="No se pudo cargar esta lista" text="Revisa tu conexión e inténtalo de nuevo.">
              <RetryButton onPress={store.retryLoad} />
            </EmptyState>
          ) : (
            <EmptyState icon="cart-outline" title="Tu lista está vacía" text="Busca productos de tu supermercado o añade cualquier cosa arriba.">
              <Pressable onPress={() => router.navigate('/buscar' as Href)} style={styles.cta}>
                <Ionicons name="search" size={18} color={colors.white} />
                <Txt style={styles.ctaText}>Buscar productos</Txt>
              </Pressable>
            </EmptyState>
          )
        }
      />

      {items.length > 0 && !partial && !typing && (
        <View style={styles.footer}>
          <View>
            <Txt variant="caption">Por comprar</Txt>
            <Txt style={styles.total}>{euro(totalToBuy)}</Txt>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Txt variant="caption">Total lista</Txt>
            <Txt style={styles.totalAll}>{euro(totalAll)}</Txt>
          </View>
        </View>
      )}
    </View>
  );
}

const Row = memo(function Row({
  item,
  onToggle,
  onQty,
}: {
  item: ListItem;
  onToggle: (id: string) => void;
  onQty: (id: string, qty: number) => void;
}) {
  const pop = useRef(new Animated.Value(1)).current;
  const toggle = () => {
    tap();
    pop.setValue(0.6);
    Animated.spring(pop, { toValue: 1, friction: 4, useNativeDriver: Platform.OS !== 'web' }).start();
    onToggle(item.id);
  };
  const total = lineTotal(item);

  return (
    <View style={[styles.row, item.checked && styles.rowDone]}>
      <Pressable
        onPress={toggle}
        hitSlop={10}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: item.checked }}
        accessibilityLabel={item.name}
      >
        <Animated.View style={[styles.check, item.checked && styles.checkOn, { transform: [{ scale: pop }] }]}>
          {item.checked && <Ionicons name="checkmark" size={18} color={colors.white} />}
        </Animated.View>
      </Pressable>
      {item.product?.thumbnail ? (
        <Image source={item.product.thumbnail} style={[styles.thumb, item.checked && { opacity: 0.45 }]} />
      ) : null}
      <Pressable style={{ flex: 1, gap: 2 }} onPress={toggle}>
        <Txt style={[styles.name, item.checked && styles.nameDone]} numberOfLines={2}>
          {item.name}
        </Txt>
        {total > 0 && (
          <Txt variant="caption">
            {item.quantity > 1 ? `${item.quantity} × ${euro(item.product!.price!)} = ` : ''}
            <Txt variant="caption" style={{ color: colors.text, fontFamily: fonts.bold }}>
              {euro(total)}
            </Txt>
          </Txt>
        )}
      </Pressable>
      {!item.checked && <QtyStepper qty={item.quantity} onChange={(n) => onQty(item.id, n)} />}
    </View>
  );
});

const styles = StyleSheet.create({
  top: { paddingTop: 11, gap: 9, width: '100%', maxWidth: 720, alignSelf: 'center' },
  // The vertical padding keeps the focus ring of the new list field from being clipped.
  lists: { gap: 8, paddingHorizontal: 16, paddingVertical: 3 },
  listChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 36,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  listChipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipDelete: {
    width: 24,
    height: 24,
    borderRadius: 12,
    marginLeft: 4,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  listChipText: { fontFamily: fonts.bold, fontSize: 14, color: colors.text },
  newChip: { borderStyle: 'dashed', borderColor: colors.primary },
  newField: {
    height: 36,
    minHeight: 36,
    gap: 4,
    paddingLeft: 14,
    paddingRight: 2,
    borderRadius: radius.pill,
    borderStyle: 'dashed',
    borderColor: colors.primary,
  },
  newInput: { flexGrow: 0, flexBasis: 'auto', width: 140 },
  newOk: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  quick: { flexDirection: 'row', gap: 8, paddingHorizontal: 16 },
  quickField: { flex: 1 },
  quickBtn: { width: 48, height: 48, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  searchBtn: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: { padding: 16, paddingBottom: 24, gap: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, marginBottom: 2 },
  sectionTitle: { fontFamily: fonts.black, letterSpacing: 0.6, fontSize: 12 },
  clear: { fontFamily: fonts.bold, color: colors.danger, fontSize: 13 },
  restore: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 44,
    marginTop: 4,
    marginBottom: 6,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.primary,
    borderStyle: 'dashed',
    backgroundColor: colors.primarySoft,
  },
  restoreText: { fontFamily: fonts.bold, color: colors.primary, fontSize: 15 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    ...shadow,
  },
  rowDone: { backgroundColor: 'transparent', shadowOpacity: 0, elevation: 0, borderWidth: 1, borderColor: colors.border },
  check: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2.5,
    borderColor: colors.faint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  thumb: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: colors.bg },
  name: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 19 },
  nameDone: { textDecorationLine: 'line-through', color: colors.faint },
  cta: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    paddingHorizontal: 20,
    height: 46,
    borderRadius: radius.pill,
  },
  ctaText: { fontFamily: fonts.bold, color: colors.white, fontSize: 15 },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
  total: { fontFamily: fonts.black, fontSize: 22, color: colors.primary },
  totalAll: { fontFamily: fonts.bold, fontSize: 16, color: colors.text },
});
