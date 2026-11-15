import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';
import { useSettings, type Diet } from '@/lib/settings';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

export const DIET_LABEL: Record<Diet, string> = {
  none: 'Ninguna',
  vegetarian: 'Vegetariana',
  vegan: 'Vegana',
};

/**
 * Reminds that a diet is hiding products (nothing when there is none).
 * Tapping it opens Perfil, where the diet is changed.
 */
export function DietChip() {
  const router = useRouter();
  const { settings } = useSettings();
  if (settings.diet === 'none') return null;
  return (
    <Pressable
      onPress={() => router.push('/household')}
      style={({ pressed }) => [styles.chip, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel={`Dieta ${DIET_LABEL[settings.diet]} activa. Cambiar en el perfil`}
    >
      <Ionicons name="leaf" size={14} color={colors.white} />
      <Txt style={styles.text}>{DIET_LABEL[settings.diet]}</Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: radius.pill,
    backgroundColor: colors.primaryDark,
  },
  text: { fontFamily: fonts.bold, fontSize: 14, color: colors.white },
});
