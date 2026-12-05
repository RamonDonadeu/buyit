import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';
import { tap } from './qty-stepper';
import { Txt } from './text';
import { colors, fonts } from './theme';

/** − n + for a small whole number that is always there (servings, diners, packages). */
export function CountStepper({
  value,
  onChange,
  label,
  min = 1,
  max,
}: {
  value: number;
  onChange: (value: number) => void;
  /** What is being counted, for screen readers: "raciones", "comensales"… */
  label: string;
  min?: number;
  max: number;
}) {
  const button = (by: -1 | 1) => {
    const off = by < 0 ? value <= min : value >= max;
    return (
      <Pressable
        onPress={() => {
          tap();
          onChange(value + by);
        }}
        disabled={off}
        style={({ pressed }) => [styles.btn, pressed && { opacity: 0.6 }, off && { opacity: 0.35 }]}
        accessibilityRole="button"
        accessibilityLabel={`${by < 0 ? 'Menos' : 'Más'} ${label}`}
      >
        <Ionicons name={by < 0 ? 'remove' : 'add'} size={22} color={colors.primary} />
      </Pressable>
    );
  };

  return (
    <View style={styles.row}>
      {button(-1)}
      <Txt style={styles.value} accessibilityLabel={`${value} ${label}`}>
        {value}
      </Txt>
      {button(1)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  btn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  value: { fontFamily: fonts.black, fontSize: 22, minWidth: 34, textAlign: 'center', color: colors.text },
});
