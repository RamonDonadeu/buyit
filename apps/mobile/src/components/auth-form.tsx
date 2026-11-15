import { Link, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Logo } from '@/ui/logo';
import { BRAND, colors, fonts, radius } from '@/ui/theme';
import { GoogleButton, googleConfigured } from './google-button';

const MESSAGES: Record<string, string> = {
  invalid_credentials: 'Email o contraseña incorrectos',
  email_taken: 'Ya existe una cuenta con ese email',
  use_google: 'Esta cuenta usa Google: pulsa "Continuar con Google"',
  invalid_input: 'Revisa los datos (contraseña de al menos 8 caracteres)',
  rate_limited: 'Demasiados intentos, espera un minuto',
  network_error: 'No se pudo conectar con el servidor',
};

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const { signIn, signUp } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const register = mode === 'register';

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      if (register) await signUp({ name: name.trim(), email: email.trim(), password });
      else await signIn({ email: email.trim(), password });
    } catch (e) {
      setError(MESSAGES[e instanceof ApiError ? e.code : ''] ?? 'Ha ocurrido un error');
    } finally {
      setBusy(false);
    }
  };

  const onGoogleError = useCallback((msg: string) => setError(msg), []);

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.brand}>
          <Logo size={72} />
          <Text style={styles.wordmark}>{BRAND}</Text>
          <Text style={styles.tagline}>Tu lista de la compra, con precios reales</Text>
        </View>

        <Text style={styles.title}>{register ? 'Crear cuenta' : 'Iniciar sesión'}</Text>

        {register && (
          <TextInput
            style={styles.input}
            placeholder="Nombre"
            placeholderTextColor={colors.faint}
            value={name}
            onChangeText={setName}
          />
        )}
        <TextInput
          style={styles.input}
          placeholder="Email"
          placeholderTextColor={colors.faint}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
        />
        <TextInput
          style={styles.input}
          placeholder="Contraseña"
          placeholderTextColor={colors.faint}
          secureTextEntry
          autoComplete={register ? 'new-password' : 'current-password'}
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={submit}
        />

        {error && <Text style={styles.error}>{error}</Text>}

        <Pressable style={[styles.primary, busy && { opacity: 0.6 }]} disabled={busy} onPress={submit}>
          {busy ? <ActivityIndicator color={colors.white} /> : <Text style={styles.primaryText}>{register ? 'Registrarme' : 'Entrar'}</Text>}
        </Pressable>

        {googleConfigured && (
          <View style={{ gap: 12 }}>
            <Text style={styles.or}>o</Text>
            <GoogleButton onError={onGoogleError} />
          </View>
        )}

        <Link href={(register ? '/login' : '/register') as Href} replace style={styles.link}>
          {register ? '¿Ya tienes cuenta? Inicia sesión' : '¿No tienes cuenta? Regístrate'}
        </Link>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 14, maxWidth: 440, width: '100%', alignSelf: 'center' },
  brand: { alignItems: 'center', gap: 6, marginBottom: 18 },
  wordmark: { fontFamily: fonts.black, fontSize: 40, color: colors.primary, letterSpacing: -0.8 },
  tagline: { fontFamily: fonts.semibold, fontSize: 15, color: colors.muted },
  title: { fontFamily: fonts.black, fontSize: 22, color: colors.text, marginBottom: 2 },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 14,
    fontSize: 16,
    fontFamily: fonts.semibold,
    color: colors.text,
  },
  primary: { backgroundColor: colors.primary, borderRadius: radius.pill, height: 50, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: colors.white, fontSize: 16, fontFamily: fonts.bold },
  error: { color: colors.danger, fontFamily: fonts.semibold },
  or: { textAlign: 'center', color: colors.muted, fontFamily: fonts.semibold },
  link: { textAlign: 'center', color: colors.primary, marginTop: 8, fontSize: 15, fontFamily: fonts.bold },
});
