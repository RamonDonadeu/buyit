import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { Logo } from './logo';
import { Txt } from './text';
import { BRAND, colors, fonts, radius } from './theme';

/**
 * Session state "unreachable": there is a saved session but the server couldn't be asked about it
 * (offline, server down). The session is kept; the user retries or chooses to sign in again.
 */
export function OfflineScreen() {
  const { retry, signOut, loading } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.wrap, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
      <Logo size={64} />
      <Txt style={styles.brand}>{BRAND}</Txt>
      <View style={styles.icon}>
        <Ionicons name="cloud-offline-outline" size={34} color={colors.primary} />
      </View>
      <Txt variant="title" style={{ textAlign: 'center' }}>
        No hay conexión con el servidor
      </Txt>
      <Txt variant="caption" style={styles.text}>
        Tu sesión sigue guardada. Comprueba tu conexión a internet y vuelve a intentarlo.
      </Txt>
      <Pressable style={[styles.primary, loading && { opacity: 0.6 }]} onPress={retry} disabled={loading}>
        {loading ? <ActivityIndicator color={colors.white} /> : <Txt style={styles.primaryText}>Reintentar</Txt>}
      </Pressable>
      <Pressable
        onPress={async () => {
          setLeaving(true);
          await signOut();
        }}
        disabled={leaving}
        hitSlop={8}
      >
        <Txt style={styles.link}>Entrar con otra cuenta</Txt>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12, backgroundColor: colors.bg },
  brand: { fontFamily: fonts.black, fontSize: 28, color: colors.primary, marginBottom: 16 },
  icon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { textAlign: 'center', fontSize: 15, maxWidth: 320, lineHeight: 21 },
  primary: {
    marginTop: 8,
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    height: 48,
    minWidth: 200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { fontFamily: fonts.bold, color: colors.white, fontSize: 16 },
  link: { fontFamily: fonts.bold, color: colors.primary, fontSize: 15, marginTop: 4 },
});
