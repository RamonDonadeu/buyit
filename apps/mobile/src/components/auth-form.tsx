import { Ionicons } from '@expo/vector-icons';
import { Link, type Href } from 'expo-router';
import { useCallback, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { keepKeyboard, keyboardGroup, useKeyboardOpen } from '@/lib/keyboard';
import { Form, type FormHandle } from '@/ui/form';
import { Logo } from '@/ui/logo';
import { TextField, type TextFieldHandle } from '@/ui/text-field';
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

/** Return key "next": moves to the following field without closing the keyboard. */
const nextKey = (field: RefObject<TextFieldHandle | null>) => ({
  returnKeyType: 'next' as const,
  submitBehavior: 'submit' as const,
  // react-native-web only knows the older prop.
  blurOnSubmit: false,
  onSubmitEditing: () => field.current?.focus(),
});

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const { signIn, signUp } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const register = mode === 'register';
  const typing = useKeyboardOpen();
  const insets = useSafeAreaInsets();
  const form = useRef<FormHandle>(null);
  const emailField = useRef<TextFieldHandle>(null);
  const passwordField = useRef<TextFieldHandle>(null);
  // `busy` is only visible after a render: two quick presses of the return key must not send twice.
  const sending = useRef(false);

  const submit = async () => {
    if (sending.current) return;
    sending.current = true;
    setError(null);
    setBusy(true);
    try {
      if (register) await signUp({ name: name.trim(), email: email.trim(), password });
      else await signIn({ email: email.trim(), password });
    } catch (e) {
      setError(MESSAGES[e instanceof ApiError ? e.code : ''] ?? 'Ha ocurrido un error');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const requestSubmit = () => form.current?.submit();

  const onGoogleError = useCallback((msg: string) => setError(msg), []);

  return (
    <ScrollView
      // Content taller than the screen starts at its very top, so centring alone cannot clear the notch.
      contentContainerStyle={[
        styles.container,
        typing
          ? [styles.containerTyping, { paddingTop: insets.top + 12 }]
          : { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      {/* The brand makes room for the form while the keyboard is on screen. */}
      {!typing && (
        <View style={styles.brand}>
          <Logo size={72} />
          <Text style={styles.wordmark}>{BRAND}</Text>
          <Text style={styles.tagline}>Tu lista de la compra, con precios reales</Text>
        </View>
      )}

      <Text style={styles.title}>{register ? 'Crear cuenta' : 'Iniciar sesión'}</Text>

      <Form ref={form} onSubmit={submit}>
        <View {...keyboardGroup} style={styles.fields}>
          {register && (
            <TextField
              id="register-name"
              style={styles.field}
              placeholder="Nombre"
              accessibilityLabel="Nombre"
              autoComplete="name"
              autoCapitalize="words"
              value={name}
              onChangeText={setName}
              {...nextKey(emailField)}
            />
          )}
          <TextField
            ref={emailField}
            id={`${mode}-email`}
            style={styles.field}
            placeholder="Email"
            accessibilityLabel="Email"
            autoCapitalize="none"
            autoCorrect={false}
            // Password managers key the saved credential on the "username" of the sign-in form.
            autoComplete={register ? 'email' : 'username'}
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
            {...nextKey(passwordField)}
          />
          <TextField
            ref={passwordField}
            id={`${mode}-password`}
            style={styles.field}
            placeholder="Contraseña"
            accessibilityLabel="Contraseña"
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete={register ? 'new-password' : 'current-password'}
            value={password}
            onChangeText={setPassword}
            returnKeyType="go"
            onSubmitEditing={requestSubmit}
            trailing={
              <Pressable
                {...keepKeyboard}
                onPress={() => setShowPassword((shown) => !shown)}
                style={({ pressed }) => [styles.eye, pressed && { opacity: 0.6 }]}
                accessibilityRole="button"
                accessibilityLabel={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={22} color={colors.muted} />
              </Pressable>
            }
          />

          {error && (
            <Text style={styles.error} role="alert">
              {error}
            </Text>
          )}

          <Pressable
            {...keepKeyboard}
            style={({ pressed }) => [styles.primary, (busy || pressed) && { opacity: 0.6 }]}
            disabled={busy}
            onPress={requestSubmit}
            accessibilityRole="button"
          >
            {busy ? (
              <ActivityIndicator color={colors.white} />
            ) : (
              <Text style={styles.primaryText}>{register ? 'Registrarme' : 'Entrar'}</Text>
            )}
          </Pressable>
        </View>
      </Form>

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
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 14, maxWidth: 440, width: '100%', alignSelf: 'center' },
  containerTyping: { justifyContent: 'flex-start', paddingVertical: 12, gap: 10 },
  brand: { alignItems: 'center', gap: 6, marginBottom: 18 },
  wordmark: { fontFamily: fonts.black, fontSize: 40, color: colors.primary, letterSpacing: -0.8 },
  tagline: { fontFamily: fonts.semibold, fontSize: 15, color: colors.muted },
  title: { fontFamily: fonts.black, fontSize: 22, color: colors.text, marginBottom: 2 },
  fields: { gap: 12 },
  field: { minHeight: 52 },
  eye: { width: 44, height: 44, marginRight: -10, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.primary, borderRadius: radius.pill, height: 50, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: colors.white, fontSize: 16, fontFamily: fonts.bold },
  error: { color: colors.danger, fontFamily: fonts.semibold },
  or: { textAlign: 'center', color: colors.muted, fontFamily: fonts.semibold },
  link: { textAlign: 'center', color: colors.primary, marginTop: 8, fontSize: 15, fontFamily: fonts.bold },
});
