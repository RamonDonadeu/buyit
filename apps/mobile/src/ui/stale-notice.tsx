import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View } from 'react-native';
import { useAuth } from '@/lib/auth';
import { RetryButton } from './retry-button';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

/** The list on screen is the one kept on the device: the server could not be asked for it. */
export function StaleNotice({ onRetry }: { onRetry: () => void }) {
  // Without a confirmed session the changes wait in memory; see `confirmed` in lib/list-store.tsx.
  const waiting = useAuth().status === 'resumed';
  return (
    <View style={styles.wrap} accessibilityRole="alert">
      <Ionicons name="cloud-offline-outline" size={20} color={colors.primary} />
      <Txt style={styles.text}>
        {waiting
          ? 'Sin conexión: esta es tu última lista. Si no cierras la app, tus cambios se enviarán al volver.'
          : 'No se pudo actualizar: esta es tu última lista guardada.'}
      </Txt>
      <RetryButton onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
  },
  // On a 320 px phone the button goes under the text instead of squeezing it.
  text: { flex: 1, minWidth: 160, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19, color: colors.text },
});
