import { Ionicons } from '@expo/vector-icons';
import { useSegments } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardOpen } from '@/lib/keyboard';
import { usePwa } from '@/lib/pwa';
import { Logo } from './logo';
import { Txt } from './text';
import { BRAND, colors, fonts, radius, shadow } from './theme';

const TAB_BAR_HEIGHT = 64;
const MENU_STEPS = 'abre el menú del navegador y elige «Instalar aplicación» o «Añadir a pantalla de inicio».';

/** Web only: "new version" notice, or else the one-off install hint. Floats above the tab bar. */
export function PwaBanner() {
  const { install, update, hintVisible, hideHint, promptInstall, applyUpdate } = usePwa();
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const typing = useKeyboardOpen();
  const bottom = insets.bottom + 12 + (segments[0] === '(tabs)' ? TAB_BAR_HEIGHT : 0);

  // A floating notice would cover the field being typed in.
  if (typing) return null;

  if (update.kind !== 'current') {
    const applying = update.kind === 'applying';
    return (
      <View style={[styles.wrap, { bottom }]} accessibilityRole="alert">
        <Ionicons name="sparkles-outline" size={20} color={colors.accent} />
        <Txt style={styles.text}>Hay una versión nueva de {BRAND}.</Txt>
        <Pressable style={styles.action} onPress={applyUpdate} disabled={applying}>
          {applying ? (
            <ActivityIndicator color={colors.white} size="small" />
          ) : (
            <Txt style={styles.actionText}>Actualizar</Txt>
          )}
        </Pressable>
      </View>
    );
  }

  if (!hintVisible) return null;
  return (
    <View style={[styles.wrap, { bottom }]}>
      <Logo size={30} inverted />
      {install.kind === 'iosManual' ? (
        <Txt style={styles.text}>
          Instala {BRAND}: toca <Ionicons name="share-outline" size={15} color={colors.white} /> Compartir y luego
          «Añadir a pantalla de inicio».
        </Txt>
      ) : install.kind === 'waiting' ? (
        <Txt style={styles.text}>Instala {BRAND}: {MENU_STEPS}</Txt>
      ) : (
        <>
          <Txt style={styles.text}>Instala {BRAND} y ábrela como una app.</Txt>
          <Pressable style={styles.action} onPress={promptInstall}>
            <Txt style={styles.actionText}>Instalar</Txt>
          </Pressable>
        </>
      )}
      <Pressable onPress={hideHint} hitSlop={10} accessibilityLabel="Ocultar">
        <Ionicons name="close" size={20} color={colors.faint} />
      </Pressable>
    </View>
  );
}

/** Permanent install entry for the profile screen; renders nothing when it can't be installed. */
export function InstallCard() {
  const { install, promptInstall } = usePwa();
  if (install.kind === 'unsupported' || install.kind === 'installed') return null;

  return (
    <View style={styles.card}>
      <Txt variant="caption" style={styles.kicker}>
        INSTALAR LA APP
      </Txt>
      {install.kind === 'iosManual' ? (
        <Txt variant="caption" style={styles.cardText}>
          En Safari, toca <Ionicons name="share-outline" size={14} color={colors.muted} /> Compartir y elige «Añadir a
          pantalla de inicio». {BRAND} se abrirá a pantalla completa, como una app.
        </Txt>
      ) : install.kind === 'waiting' ? (
        <Txt variant="caption" style={styles.cardText}>
          Para instalar {BRAND}, {MENU_STEPS}
        </Txt>
      ) : (
        <>
          <Txt variant="caption" style={styles.cardText}>
            Añade {BRAND} a tu pantalla de inicio o escritorio para abrirla como una app.
          </Txt>
          <Pressable
            style={[styles.cardButton, install.kind === 'prompting' && { opacity: 0.6 }]}
            onPress={promptInstall}
            disabled={install.kind === 'prompting'}
          >
            <Ionicons name="download-outline" size={18} color={colors.white} />
            <Txt style={styles.actionText}>Instalar {BRAND}</Txt>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    maxWidth: 520,
    marginHorizontal: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.text,
    borderRadius: radius.md,
    paddingVertical: 10,
    paddingHorizontal: 12,
    ...shadow,
  },
  text: { color: colors.white, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19, flex: 1 },
  action: {
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    height: 34,
    minWidth: 92,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { color: colors.white, fontFamily: fonts.bold, fontSize: 14 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, gap: 10, ...shadow },
  kicker: { fontFamily: fonts.black, letterSpacing: 0.6, fontSize: 12 },
  cardText: { fontSize: 14, lineHeight: 20 },
  cardButton: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
