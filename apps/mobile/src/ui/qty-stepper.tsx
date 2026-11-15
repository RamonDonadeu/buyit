import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef } from 'react';
import { Animated, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

export const tap = () => {
  if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
};

/**
 * Quantity control with instant visual feedback:
 * qty 0 shows an "Añadir" pill; otherwise a filled − n + pill whose number pops on every change.
 */
export function QtyStepper({ qty, onChange }: { qty: number; onChange: (qty: number) => void }) {
  const scale = useRef(new Animated.Value(1)).current;
  const prev = useRef(qty);

  useEffect(() => {
    if (prev.current === qty) return;
    prev.current = qty;
    scale.setValue(1.35);
    Animated.spring(scale, { toValue: 1, friction: 4, tension: 220, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [qty, scale]);

  const set = (n: number) => {
    tap();
    onChange(n);
  };

  if (qty <= 0) {
    return (
      <Pressable
        onPress={() => set(1)}
        style={({ pressed }) => [styles.add, pressed && styles.pressed]}
        accessibilityLabel="Añadir a la lista"
        hitSlop={6}
      >
        <Ionicons name="add" size={18} color={colors.primary} />
        <Txt style={styles.addText}>Añadir</Txt>
      </Pressable>
    );
  }

  return (
    <View style={styles.pill}>
      <Pressable
        onPress={() => set(qty - 1)}
        style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
        accessibilityLabel={qty === 1 ? 'Quitar de la lista' : 'Uno menos'}
        hitSlop={6}
      >
        <Ionicons name={qty === 1 ? 'trash-outline' : 'remove'} size={18} color={colors.white} />
      </Pressable>
      <Animated.View style={{ transform: [{ scale }] }}>
        <Txt style={styles.qty}>{qty}</Txt>
      </Animated.View>
      <Pressable
        onPress={() => set(qty + 1)}
        style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
        accessibilityLabel="Uno más"
        hitSlop={6}
      >
        <Ionicons name="add" size={18} color={colors.white} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  add: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 14,
    height: 36,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  addText: { fontFamily: fonts.bold, color: colors.primary, fontSize: 14 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  btn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  qty: { fontFamily: fonts.black, color: colors.white, fontSize: 16, minWidth: 22, textAlign: 'center' },
  pressed: { opacity: 0.6, transform: [{ scale: 0.92 }] },
});
