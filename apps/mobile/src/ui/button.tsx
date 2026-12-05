import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

type Kind = 'primary' | 'soft' | 'danger';

const LOOK: Record<Kind, { background: string; tint: string }> = {
  primary: { background: colors.primary, tint: colors.white },
  soft: { background: colors.primarySoft, tint: colors.primaryDark },
  danger: { background: colors.accentSoft, tint: colors.danger },
};

/** The app's pill button. While `busy` it shows a spinner and cannot be pressed again. */
export function Button({
  label,
  icon,
  kind = 'primary',
  busy = false,
  disabled = false,
  style,
  ...rest
}: Omit<PressableProps, 'style' | 'children' | 'disabled'> & {
  label: string;
  icon?: keyof typeof Ionicons.glyphMap;
  kind?: Kind;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { background, tint } = LOOK[kind];
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityLabel={label}
      {...rest}
      disabled={off}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: background },
        pressed && { opacity: 0.75 },
        disabled && { opacity: 0.4 },
        style,
      ]}
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
    >
      {busy ? (
        <ActivityIndicator color={tint} />
      ) : (
        <>
          {icon ? <Ionicons name={icon} size={18} color={tint} /> : null}
          <Txt style={[styles.label, { color: tint }]}>{label}</Txt>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { fontFamily: fonts.bold, fontSize: 15, textAlign: 'center' },
});
