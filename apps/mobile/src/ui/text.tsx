import { StyleSheet, Text, type TextProps } from 'react-native';
import { colors, fonts } from './theme';

const variants = StyleSheet.create({
  display: { fontFamily: fonts.black, fontSize: 28, color: colors.text, letterSpacing: -0.3 },
  title: { fontFamily: fonts.bold, fontSize: 20, color: colors.text },
  body: { fontFamily: fonts.semibold, fontSize: 16, color: colors.text },
  label: { fontFamily: fonts.bold, fontSize: 15, color: colors.text },
  caption: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
});

/** Text with the app font applied (React Native does not inherit fonts). */
export function Txt({ variant = 'body', style, ...rest }: TextProps & { variant?: keyof typeof variants }) {
  return <Text {...rest} style={[variants[variant], style]} />;
}
