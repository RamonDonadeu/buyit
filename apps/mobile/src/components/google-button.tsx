import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useAuth } from '@/lib/auth';

WebBrowser.maybeCompleteAuthSession();

const ids = {
  webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
  androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
  iosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
};

export const googleConfigured = Object.values(ids).some(Boolean);

/** Render only when `googleConfigured`: the provider hook throws without a client id. */
export function GoogleButton({ onError }: { onError: (msg: string) => void }) {
  const { signInWithGoogle } = useAuth();
  const [request, response, promptAsync] = Google.useIdTokenAuthRequest(ids);

  useEffect(() => {
    if (response?.type !== 'success') return;
    const idToken = response.params.id_token;
    if (!idToken) return onError('Google no devolvió un token válido');
    signInWithGoogle(idToken).catch(() => onError('No se pudo iniciar sesión con Google'));
  }, [response, signInWithGoogle, onError]);

  return (
    <Pressable style={styles.button} disabled={!request} onPress={() => promptAsync()}>
      <Text style={styles.text}>Continuar con Google</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { borderWidth: 1, borderColor: '#d0d5dd', borderRadius: 10, padding: 14, alignItems: 'center' },
  text: { fontSize: 16, fontWeight: '600', color: '#101828' },
});
