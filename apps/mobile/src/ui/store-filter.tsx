import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { api, type Store } from '@/lib/api';
import { storage } from '@/lib/storage';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

/** Store selection (empty = all stores), remembered per screen under `storageKey`. */
export function useStoreFilter(storageKey: string) {
  const [stores, setStores] = useState<Store[]>([]);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    api.stores().then(setStores).catch(() => {});
    storage
      .get(storageKey)
      .then((v) => v && setSelected(JSON.parse(v)))
      .catch(() => {});
  }, [storageKey]);

  const toggle = useCallback(
    (id: string | null) => {
      setSelected((prev) => {
        let next = id === null ? [] : prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id];
        if (stores.length > 1 && next.length === stores.length) next = []; // every store picked = "Todos"
        storage.set(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [stores.length, storageKey],
  );

  return { stores, selected, toggle };
}

/** Horizontal chip row: optional leading chips, then "Todos" + one chip per store. */
export function StoreChips({
  stores,
  selected,
  onToggle,
  leading,
}: {
  stores: Store[];
  selected: string[];
  onToggle: (id: string | null) => void;
  leading?: ReactNode;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.chips}
    >
      {leading}
      {leading ? <View style={styles.divider} /> : null}
      <Chip label="Todos" active={selected.length === 0} onPress={() => onToggle(null)} />
      {stores.map((s) => (
        <Chip key={s.id} label={s.name} active={selected.includes(s.id)} onPress={() => onToggle(s.id)} />
      ))}
    </ScrollView>
  );
}

export function Chip({
  label,
  active,
  onPress,
  icon,
  accent = false,
  tall = false,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  icon?: keyof typeof Ionicons.glyphMap;
  accent?: boolean;
  /** A full-size touch target. */
  tall?: boolean;
}) {
  const tint = accent ? colors.accent : colors.primary;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        tall && styles.tall,
        accent && { borderColor: colors.accentSoft },
        active && { backgroundColor: tint, borderColor: tint },
        pressed && { opacity: 0.7 },
      ]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: active }}
    >
      {icon ? (
        <Ionicons name={icon} size={15} color={active ? colors.white : tint} />
      ) : (
        active && <Ionicons name="checkmark" size={15} color={colors.white} />
      )}
      <Txt style={[styles.chipText, active && { color: colors.white }]}>{label}</Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 8, paddingHorizontal: 16 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 14,
    height: 34,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  tall: { height: 44, paddingHorizontal: 16 },
  divider: { width: 1, height: 22, backgroundColor: colors.border, alignSelf: 'center' },
  chipText: { fontFamily: fonts.bold, fontSize: 14, color: colors.text },
});
