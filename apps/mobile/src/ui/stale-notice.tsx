import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View } from 'react-native';
import { useListStore } from '@/lib/list-store';
import { isKnown } from '@/lib/machines/list-load';
import { RetryButton } from './retry-button';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

/**
 * Over the list: changes that are only in this phone's memory, or a list the server could not be
 * asked for. Reintentar is offered once asking has failed; the screen has its own for a list with
 * nothing loaded.
 */
export function StaleNotice() {
  const { held, status, itemsStatus, retryLoad } = useListStore();
  const failed = isKnown(itemsStatus) && (status === 'stale' || itemsStatus === 'stale');
  if (held === 0 && !failed) return null;
  return (
    <View style={styles.wrap} accessibilityRole="alert">
      <Ionicons name={failed ? 'cloud-offline-outline' : 'cloud-upload-outline'} size={20} color={colors.primary} />
      <Txt style={styles.text}>
        {held > 0
          ? 'Tienes cambios sin enviar. No cierres la app: se enviarán en cuanto haya conexión.'
          : 'No se pudo actualizar: esta es tu última lista guardada.'}
      </Txt>
      {failed && <RetryButton onPress={retryLoad} />}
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
