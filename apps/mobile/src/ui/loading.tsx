import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { EmptyState } from './empty-state';
import { RetryButton } from './retry-button';
import { colors } from './theme';

export function Loading() {
  return (
    <View style={styles.wrap}>
      <ActivityIndicator size="large" color={colors.primary} accessibilityLabel="Cargando" />
    </View>
  );
}

/** The failed state of a screen that has nothing to show. */
export function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <EmptyState icon="cloud-offline-outline" title={`No se pudo cargar ${what}`} text="Comprueba tu conexión e inténtalo de nuevo.">
      <RetryButton onPress={onRetry} />
    </EmptyState>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingVertical: 48, alignItems: 'center' },
});
