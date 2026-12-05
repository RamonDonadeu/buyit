import {
  Nunito_400Regular,
  Nunito_600SemiBold,
  Nunito_700Bold,
  Nunito_800ExtraBold,
  useFonts,
} from '@expo-google-fonts/nunito';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useRef } from 'react';
import { KeyboardAvoidingView } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '@/lib/auth';
import { FavoritesProvider } from '@/lib/favorites';
import { useViewportKeyboard } from '@/lib/keyboard';
import { ListStoreProvider } from '@/lib/list-store';
import { PwaProvider } from '@/lib/pwa';
import { SettingsProvider } from '@/lib/settings';
import { OfflineScreen } from '@/ui/offline-screen';
import { PwaBanner } from '@/ui/pwa-banner';
import { colors } from '@/ui/theme';
import { ToastProvider } from '@/ui/toast';

SplashScreen.preventAutoHideAsync();

function Routes() {
  const { user, loading, status } = useAuth();
  const [fontsLoaded] = useFonts({ Nunito_400Regular, Nunito_600SemiBold, Nunito_700Bold, Nunito_800ExtraBold });
  const ready = !loading && fontsLoaded;
  // After the first boot, "restoring" only happens when retrying from the offline screen.
  const booted = useRef(false);
  if (ready) booted.current = true;

  useEffect(() => {
    if (ready) SplashScreen.hideAsync();
  }, [ready]);

  if (!booted.current) return null;
  // Saved session that couldn't be checked (offline): never fall back to the login screen.
  if (status === 'unreachable' || status === 'restoring') return <OfflineScreen />;

  const stack = (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Protected guard={!!user}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="household" />
        <Stack.Screen name="categorias/index" />
        <Stack.Screen name="categorias/[cat]" />
        <Stack.Screen name="receta/[id]" />
        <Stack.Screen name="receta/editar" />
        <Stack.Screen name="receta/revisar" />
        <Stack.Screen name="menu-compra" />
      </Stack.Protected>
      <Stack.Protected guard={!user}>
        <Stack.Screen name="login" />
        <Stack.Screen name="register" />
      </Stack.Protected>
    </Stack>
  );

  // The active list and favorites are shared by the tabs and the screens pushed over them
  // (e.g. Categorías), so they live here — only while signed in, and reset when the user changes.
  return user ? (
    <ListStoreProvider key={user.id}>
      <FavoritesProvider>{stack}</FavoritesProvider>
    </ListStoreProvider>
  ) : (
    stack
  );
}

export default function RootLayout() {
  useViewportKeyboard();
  return (
    // On web expo-router's own provider always reports zero insets; this one reads env(safe-area-inset-*).
    <SafeAreaProvider>
      <PwaProvider>
        <AuthProvider>
          <SettingsProvider>
            {/* Native keyboard handling for every screen; a no-op on web, see lib/keyboard.web.ts. */}
            <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
              <ToastProvider>
                <Routes />
                <PwaBanner />
              </ToastProvider>
            </KeyboardAvoidingView>
          </SettingsProvider>
        </AuthProvider>
      </PwaProvider>
    </SafeAreaProvider>
  );
}
