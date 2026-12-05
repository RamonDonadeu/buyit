import { Ionicons } from '@expo/vector-icons';
import { memo, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { UNITS, type IngredientDraft, type Unit } from '@/lib/machines/recipe-form';
import { Chip } from './store-filter';
import { Txt } from './text';
import { TextField, type TextFieldHandle } from './text-field';
import { colors, fonts, radius } from './theme';

export interface IngredientActions {
  change: (key: string, change: Partial<Omit<IngredientDraft, 'key'>>) => void;
  move: (key: string, by: -1 | 1) => void;
  remove: (key: string) => void;
  pickUnit: (key: string) => void;
}

/** One ingredient: its name and removal on top; amount, unit and order underneath. */
export const IngredientRow = memo(function IngredientRow({
  row,
  number,
  first,
  last,
  error,
  autoFocus,
  actions,
}: {
  row: IngredientDraft;
  number: number;
  first: boolean;
  last: boolean;
  error?: string;
  autoFocus: boolean;
  actions: IngredientActions;
}) {
  const name = useRef<TextFieldHandle>(null);
  const quantity = useRef<TextFieldHandle>(null);
  const toTaste = row.unit === 'al gusto';

  useEffect(() => {
    if (autoFocus) name.current?.focus();
  }, [autoFocus]);

  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <TextField
          ref={name}
          style={styles.grow}
          placeholder="Ingrediente (p. ej. arroz)"
          accessibilityLabel={`Nombre del ingrediente ${number}`}
          value={row.name}
          onChangeText={(v) => actions.change(row.key, { name: v })}
          maxLength={80}
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => !toTaste && quantity.current?.focus()}
        />
        <IconButton icon="trash-outline" label={`Quitar el ingrediente ${number}`} onPress={() => actions.remove(row.key)} />
      </View>
      <View style={styles.line}>
        <TextField
          ref={quantity}
          style={[styles.quantity, toTaste && { opacity: 0.4 }]}
          placeholder={toTaste ? '—' : 'Cant.'}
          accessibilityLabel={`Cantidad del ingrediente ${number}`}
          value={toTaste ? '' : row.quantity}
          editable={!toTaste}
          onChangeText={(v) => actions.change(row.key, { quantity: v })}
          inputMode="decimal"
          maxLength={10}
          returnKeyType="done"
        />
        <Pressable
          onPress={() => actions.pickUnit(row.key)}
          style={({ pressed }) => [styles.unit, pressed && { opacity: 0.7 }]}
          accessibilityRole="button"
          accessibilityLabel={`Unidad del ingrediente ${number}: ${row.unit}`}
        >
          <Txt style={styles.unitText} numberOfLines={1}>
            {row.unit}
          </Txt>
          <Ionicons name="chevron-down" size={16} color={colors.muted} />
        </Pressable>
        <IconButton icon="arrow-up" label={`Subir el ingrediente ${number}`} disabled={first} onPress={() => actions.move(row.key, -1)} />
        <IconButton icon="arrow-down" label={`Bajar el ingrediente ${number}`} disabled={last} onPress={() => actions.move(row.key, 1)} />
      </View>
      {error ? <Txt style={styles.error}>{error}</Txt> : null}
    </View>
  );
});

function IconButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.icon, pressed && { opacity: 0.5 }, disabled && { opacity: 0.25 }]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Ionicons name={icon} size={20} color={colors.muted} />
    </Pressable>
  );
}

/** Bottom sheet with the fixed set of units; open while `current` is set. */
export function UnitSheet({
  current,
  onPick,
  onClose,
}: {
  current: Unit | null;
  onPick: (unit: Unit) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  // Keeps the last selection drawn while the sheet fades out.
  const [shown, setShown] = useState(current);
  useEffect(() => {
    if (current) setShown(current);
  }, [current]);

  return (
    <Modal visible={!!current} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Cerrar">
        <Pressable style={[styles.sheet, { paddingBottom: 20 + insets.bottom }]} onPress={() => {}}>
          <Txt variant="title">Unidad</Txt>
          <View style={styles.units}>
            {UNITS.map((u) => (
              <Chip key={u} tall label={u} active={u === shown} onPress={() => onPick(u)} />
            ))}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  row: { gap: 6, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  grow: { flex: 1 },
  quantity: { width: 82, paddingHorizontal: 10 },
  unit: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  unitText: { flexShrink: 1, fontFamily: fonts.bold, fontSize: 15 },
  icon: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  error: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(27,36,32,0.45)' },
  sheet: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    padding: 20,
    gap: 14,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  units: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
});
