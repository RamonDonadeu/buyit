import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Txt } from './text';
import { colors, fonts, radius, shadow } from './theme';

/**
 * Confirmation modal (Alert.alert does nothing on web, so we draw our own).
 * With `dontAskAgain`, it shows a "No volver a mostrar esto" checkbox and passes its value to onConfirm.
 */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  destructive = false,
  dontAskAgain = false,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  dontAskAgain?: boolean;
  onConfirm: (dontAskAgain: boolean) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [skip, setSkip] = useState(false);

  useEffect(() => {
    if (visible) setSkip(false);
  }, [visible]);

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm(skip);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={busy ? undefined : onCancel}>
        <Pressable style={styles.card} onPress={() => {}}>
          <Txt variant="title">{title}</Txt>
          <Txt variant="caption" style={styles.message}>
            {message}
          </Txt>
          {dontAskAgain && (
            <Pressable
              style={styles.skip}
              onPress={() => setSkip((s) => !s)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: skip }}
              accessibilityLabel="No volver a mostrar esto"
            >
              <View style={[styles.box, skip && styles.boxOn]}>
                {skip && <Ionicons name="checkmark" size={14} color={colors.white} />}
              </View>
              <View style={{ flex: 1 }}>
                <Txt style={styles.skipText}>No volver a mostrar esto</Txt>
                <Txt variant="caption" style={{ fontSize: 12 }}>
                  Puedes cambiarlo en Perfil › Ajustes
                </Txt>
              </View>
            </Pressable>
          )}
          <View style={styles.actions}>
            <Pressable style={[styles.btn, styles.cancel]} onPress={onCancel} disabled={busy}>
              <Txt style={styles.cancelText}>Cancelar</Txt>
            </Pressable>
            <Pressable
              style={[styles.btn, { backgroundColor: destructive ? colors.danger : colors.primary }]}
              onPress={confirm}
              disabled={busy}
            >
              {busy ? <ActivityIndicator color={colors.white} /> : <Txt style={styles.confirmText}>{confirmLabel}</Txt>}
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(27,36,32,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 380, backgroundColor: colors.surface, borderRadius: radius.lg, padding: 20, gap: 10, ...shadow },
  message: { fontSize: 15, lineHeight: 21 },
  skip: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.faint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  skipText: { fontFamily: fonts.bold, fontSize: 14 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  btn: { flex: 1, height: 46, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  cancel: { backgroundColor: colors.bg },
  cancelText: { fontFamily: fonts.bold, color: colors.text },
  confirmText: { fontFamily: fonts.bold, color: colors.white },
});
