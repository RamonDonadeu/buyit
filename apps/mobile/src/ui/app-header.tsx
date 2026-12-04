import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { useKeyboardOpen } from '@/lib/keyboard';
import { Logo } from './logo';
import { Txt } from './text';
import { BRAND, colors, fonts } from './theme';

/** Brand header: logo + wordmark + section, avatar opens the profile/family screen. */
export function AppHeader({ subtitle, back = false }: { subtitle?: string; back?: boolean }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const initial = user?.name?.trim()?.[0]?.toUpperCase() ?? '?';
  const typing = useKeyboardOpen();

  // On the tabs the brand gives its room to the screen while typing; pushed screens keep "Volver".
  if (typing && !back) return <View style={{ height: insets.top, backgroundColor: colors.primary }} />;

  return (
    <View style={[styles.wrap, { paddingTop: insets.top + 10 }]}>
      <View style={styles.inner}>
        {back ? (
          <Pressable
            // No history (e.g. the page was reloaded on this screen): go home instead of doing nothing.
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            hitSlop={12}
            style={styles.back}
            accessibilityLabel="Volver"
          >
            <Ionicons name="chevron-back" size={26} color={colors.white} />
          </Pressable>
        ) : null}
        <Logo size={38} inverted />
        <View style={{ flex: 1 }}>
          <Txt style={styles.brand}>{BRAND}</Txt>
          {subtitle ? (
            <Txt style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Txt>
          ) : null}
        </View>
        {!back && (
          <Pressable
            onPress={() => router.push('/household')}
            style={styles.avatar}
            accessibilityLabel="Perfil y familia"
          >
            <Txt style={styles.avatarText}>{initial}</Txt>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: colors.primary,
    paddingBottom: 14,
    paddingHorizontal: 16,
    borderBottomLeftRadius: 22,
    borderBottomRightRadius: 22,
  },
  inner: { flexDirection: 'row', alignItems: 'center', gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  back: { marginRight: -4 },
  brand: { fontFamily: fonts.black, fontSize: 24, color: colors.white, letterSpacing: -0.4, lineHeight: 28 },
  subtitle: { fontFamily: fonts.semibold, fontSize: 14, color: '#CDE8D8' },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.7)',
  },
  avatarText: { fontFamily: fonts.black, color: colors.white, fontSize: 17 },
});
