import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { formatQuantity } from '@/lib/machines/recipe-form';
import type { Candidate, Edit, Row } from '@/lib/machines/review';
import { Button } from './button';
import { CountStepper } from './count-stepper';
import { tap } from './qty-stepper';
import { Chip } from './store-filter';
import { Txt } from './text';
import { colors, euro, fonts, radius, shadow } from './theme';

/** Thumbnail, name, store and price of a product. */
export function ProductSummary({ product }: { product: Candidate }) {
  return (
    <View style={styles.product}>
      {product.thumbnail ? (
        <Image source={product.thumbnail} style={styles.thumb} contentFit="cover" />
      ) : (
        <View style={styles.thumb} />
      )}
      <View style={styles.productText}>
        <Txt style={styles.productName} numberOfLines={2}>
          {product.name}
        </Txt>
        <Txt variant="caption" numberOfLines={1}>
          {[product.storeName, product.packaging].filter(Boolean).join(' · ')}
        </Txt>
      </View>
      {product.price ? <Txt style={styles.price}>{euro(product.price)}</Txt> : null}
    </View>
  );
}

function notes({ suggestion, product, onList }: Row): { text: string; warning: boolean }[] {
  const out: { text: string; warning: boolean }[] = [];
  if (!product) {
    out.push({ text: suggestion.source === 'notFound' ? 'Sin producto: se añade como texto' : 'Se añade como texto', warning: false });
    return out;
  }
  if (!product.calculated) out.push({ text: 'Cantidad sin calcular: revisa cuántos necesitas', warning: true });
  if (!suggestion.confident && suggestion.product?.id === product.id) out.push({ text: 'Sugerencia dudosa: compruébala', warning: true });
  if (onList) {
    out.push({
      text: onList.bought ? 'Ya comprado: volverá a la lista con esta cantidad' : `Ya en la lista: ${onList.quantity}. Se sumará.`,
      warning: false,
    });
  }
  return out;
}

export const ReviewRow = memo(function ReviewRow({
  row,
  onEdit,
  onChange,
}: {
  row: Row;
  onEdit: (id: string, change: Edit) => void;
  /** Open the product picker for this line. */
  onChange: (id: string) => void;
}) {
  const { suggestion, product, checked } = row;
  const amount = formatQuantity(suggestion.quantity, suggestion.unit);
  const toggle = () => {
    tap();
    onEdit(row.id, { checked: !checked });
  };

  return (
    <View style={[styles.card, !checked && styles.off]}>
      <Pressable
        onPress={toggle}
        style={({ pressed }) => [styles.head, pressed && { opacity: 0.7 }]}
        accessibilityRole="checkbox"
        aria-checked={checked}
        accessibilityLabel={`Añadir ${suggestion.name}`}
      >
        <View style={[styles.box, checked && styles.boxOn]}>
          {checked && <Ionicons name="checkmark" size={18} color={colors.white} />}
        </View>
        <View style={{ flex: 1 }}>
          <Txt variant="label">{[suggestion.name, amount].filter(Boolean).join(' · ')}</Txt>
          {suggestion.sources.length > 0 && <Txt variant="caption">De: {suggestion.sources.join(', ')}</Txt>}
        </View>
      </Pressable>

      {product && <ProductSummary product={product} />}
      {notes(row).map((n) => (
        <View key={n.text} style={styles.note}>
          <Ionicons name={n.warning ? 'alert-circle' : 'information-circle'} size={16} color={n.warning ? colors.danger : colors.muted} />
          <Txt style={[styles.noteText, n.warning && { color: colors.danger }]}>{n.text}</Txt>
        </View>
      ))}

      <View style={styles.controls}>
        {product ? (
          <CountStepper value={row.packages} onChange={(packages) => onEdit(row.id, { packages })} label="paquetes" max={999} />
        ) : (
          <View />
        )}
        <Button
          kind="soft"
          icon="swap-horizontal"
          label="Cambiar"
          accessibilityLabel={`Cambiar el producto de ${suggestion.name}`}
          onPress={() => onChange(row.id)}
        />
      </View>
      <View style={styles.pantry}>
        <Chip tall label="Siempre tengo" active={row.pantry} onPress={() => onEdit(row.id, { pantry: !row.pantry })} />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 12, gap: 8, ...shadow },
  off: { backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  box: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  product: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  thumb: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: colors.bg },
  productText: { flex: 1, minWidth: 0 },
  productName: { fontFamily: fonts.bold, fontSize: 14, lineHeight: 18 },
  price: { fontFamily: fonts.black, fontSize: 15 },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  noteText: { flex: 1, fontFamily: fonts.bold, fontSize: 13, color: colors.muted },
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pantry: { alignItems: 'flex-start' },
});
