import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet } from 'react-native';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

/** "Reintentar" button for the failed state of any load. */
export function RetryButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.retry, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
    >
      <Ionicons name="refresh" size={16} color={colors.white} />
      <Txt style={styles.text}>Reintentar</Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    height: 40,
    marginTop: 4,
  },
  text: { fontFamily: fonts.bold, color: colors.white, fontSize: 14 },
});
