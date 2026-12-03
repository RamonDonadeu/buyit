import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useSettings } from '@/lib/settings';
import { usePolling } from '@/lib/use-polling';
import { AppHeader } from '@/ui/app-header';
import { DIET_LABEL } from '@/ui/diet-chip';
import { InstallCard } from '@/ui/pwa-banner';
import { tap } from '@/ui/qty-stepper';
import { Txt } from '@/ui/text';
import { colors, fonts, radius, shadow } from '@/ui/theme';

export default function HouseholdScreen() {
  const { user, signOut } = useAuth();
  const { settings, setSetting } = useSettings();
  const { data: households, refresh } = usePolling(() => api.households(), 10000);
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [size, setSizeLocal] = useState<number | null>(null);
  const home = households?.[0];
  const shownSize = size ?? home?.size ?? 2;

  const setSize = async (n: number) => {
    if (!home || n < 1 || n > 30) return;
    tap();
    setSizeLocal(n); // instant feedback
    await api.updateHousehold(home.id, { size: n }).catch(() => {});
    refresh();
  };

  const makeInvite = async () => {
    if (!home) return;
    const r = await api.createInvite(home.id).catch(() => null);
    setInvite(r?.code ?? null);
  };

  const join = async () => {
    setMessage(null);
    try {
      await api.joinHousehold(code.trim());
      setCode('');
      setMessage('¡Listo! Ya compartís listas.');
      refresh();
    } catch (e) {
      setMessage(e instanceof ApiError && e.code === 'invalid_code' ? 'Código no válido o caducado' : 'No se pudo unir');
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <AppHeader subtitle="Perfil y familia" back />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={[styles.card, styles.profile]}>
          <View style={styles.avatar}>
            <Txt style={styles.avatarText}>{user?.name?.[0]?.toUpperCase()}</Txt>
          </View>
          <View style={{ flex: 1 }}>
            <Txt variant="title">{user?.name}</Txt>
            <Txt variant="caption">{user?.email}</Txt>
          </View>
        </View>

        {households?.map((h) => (
          <View key={h.id} style={styles.card}>
            <Txt variant="caption" style={styles.kicker}>TU GRUPO</Txt>
            <Txt variant="title">{h.name}</Txt>
            <View style={styles.members}>
              {h.members.map((m) => (
                <View key={m.id} style={styles.member}>
                  <Ionicons name="person-circle" size={18} color={colors.primary} />
                  <Txt style={styles.memberText}>{m.name}</Txt>
                </View>
              ))}
            </View>
          </View>
        ))}

        {home && (
          <View style={styles.card}>
            <Txt variant="caption" style={styles.kicker}>PERSONAS EN LA FAMILIA</Txt>
            <View style={styles.stepper}>
              <Pressable style={styles.stepBtn} onPress={() => setSize(shownSize - 1)} accessibilityLabel="Una persona menos">
                <Ionicons name="remove" size={22} color={colors.primary} />
              </Pressable>
              <Txt style={styles.size}>{shownSize}</Txt>
              <Pressable style={styles.stepBtn} onPress={() => setSize(shownSize + 1)} accessibilityLabel="Una persona más">
                <Ionicons name="add" size={22} color={colors.primary} />
              </Pressable>
            </View>
            <Txt variant="caption">Se usa para calcular el coste del menú semanal para toda la familia.</Txt>
          </View>
        )}

        <View style={styles.card}>
          <Txt variant="caption" style={styles.kicker}>COMPARTIR TUS LISTAS</Txt>
          <Txt variant="caption">Genera un código y pásaselo a quien quieras. Caduca en 7 días.</Txt>
          <Pressable style={styles.button} onPress={makeInvite}>
            <Ionicons name="share-social" size={18} color={colors.white} />
            <Txt style={styles.buttonText}>Generar código</Txt>
          </Pressable>
          {invite && (
            <Txt selectable style={styles.code}>
              {invite}
            </Txt>
          )}
        </View>

        <View style={styles.card}>
          <Txt variant="caption" style={styles.kicker}>UNIRME CON UN CÓDIGO</Txt>
          <TextInput
            style={styles.input}
            placeholder="Código de 8 letras"
            placeholderTextColor={colors.faint}
            autoCapitalize="characters"
            value={code}
            onChangeText={setCode}
          />
          <Pressable style={[styles.button, !code.trim() && { opacity: 0.4 }]} disabled={!code.trim()} onPress={join}>
            <Txt style={styles.buttonText}>Unirme</Txt>
          </Pressable>
          {message && <Txt variant="caption">{message}</Txt>}
        </View>

        <View style={styles.card}>
          <Txt variant="caption" style={styles.kicker}>MI DIETA</Txt>
          <View style={styles.segment}>
            {(['none', 'vegetarian', 'vegan'] as const).map((d) => {
              const on = settings.diet === d;
              return (
                <Pressable
                  key={d}
                  onPress={() => {
                    tap();
                    setSetting('diet', d);
                  }}
                  style={[styles.segmentBtn, on && styles.segmentOn]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                >
                  {d !== 'none' && <Ionicons name="leaf" size={14} color={on ? colors.white : colors.primary} />}
                  <Txt style={[styles.segmentText, on && { color: colors.white }]}>{DIET_LABEL[d]}</Txt>
                </Pressable>
              );
            })}
          </View>
          <Txt variant="caption" style={{ fontSize: 13, lineHeight: 18 }}>
            {settings.diet === 'vegetarian'
              ? 'Se ocultan la carne, el pescado y el marisco, y los productos que los llevan en el nombre (p. ej. "pizza de jamón").'
              : settings.diet === 'vegan'
                ? 'Además de carne y pescado, se ocultan lácteos, quesos, yogures, huevos y miel. Las alternativas vegetales (bebida de avena, tofu…) se mantienen.'
                : 'Elige una dieta para ver solo los productos que puedes comprar en Buscar, Ofertas y Categorías.'}
            {settings.diet !== 'none' ? ' Es orientativo: no revisa ingredientes secundarios ni trazas.' : ''}
          </Txt>
        </View>

        <View style={styles.card}>
          <Txt variant="caption" style={styles.kicker}>AJUSTES</Txt>
          <SettingRow
            label="Confirmar antes de «Devolver todo a la lista»"
            value={settings.confirmUncheckAll}
            onChange={(v) => setSetting('confirmUncheckAll', v)}
          />
          <SettingRow
            label="Confirmar antes de «Vaciar carrito»"
            value={settings.confirmClearCart}
            onChange={(v) => setSetting('confirmClearCart', v)}
          />
          <Txt variant="caption" style={{ fontSize: 12 }}>
            Se guardan en este dispositivo.
          </Txt>
        </View>

        <InstallCard />

        <Pressable style={styles.logout} onPress={signOut}>
          <Ionicons name="log-out-outline" size={18} color={colors.danger} />
          <Txt style={styles.logoutText}>Cerrar sesión</Txt>
        </Pressable>
      </ScrollView>
    </View>
  );
}

function SettingRow({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={styles.settingRow}>
      <Txt style={styles.settingLabel}>{label}</Txt>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.border, true: colors.primary }}
        thumbColor={colors.white}
        accessibilityLabel={label}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  segment: { flexDirection: 'row', gap: 6, backgroundColor: colors.bg, borderRadius: radius.pill, padding: 4 },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    gap: 4,
    height: 38,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentOn: { backgroundColor: colors.primary },
  segmentText: { fontFamily: fonts.bold, fontSize: 13, color: colors.text },
  settingRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  settingLabel: { flex: 1, fontFamily: fonts.semibold, fontSize: 15 },
  content: { padding: 16, gap: 14, width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, gap: 10, ...shadow },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fonts.black, color: colors.white, fontSize: 22 },
  kicker: { fontFamily: fonts.black, letterSpacing: 0.6, fontSize: 12 },
  members: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  member: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.primarySoft, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  memberText: { fontFamily: fonts.bold, fontSize: 13, color: colors.primaryDark },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  stepBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  size: { fontFamily: fonts.black, fontSize: 30, minWidth: 36, textAlign: 'center', color: colors.text },
  input: {
    height: 48,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.text,
    letterSpacing: 2,
  },
  button: { flexDirection: 'row', gap: 8, backgroundColor: colors.primary, borderRadius: radius.pill, height: 46, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontFamily: fonts.bold, color: colors.white, fontSize: 15 },
  code: { fontFamily: fonts.black, fontSize: 30, letterSpacing: 5, textAlign: 'center', color: colors.primaryDark },
  logout: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', paddingVertical: 14 },
  logoutText: { fontFamily: fonts.bold, color: colors.danger, fontSize: 15 },
});
