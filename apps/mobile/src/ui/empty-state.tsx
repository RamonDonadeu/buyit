import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Txt } from './text';
import { colors } from './theme';

export function EmptyState({
  icon,
  title,
  text,
  children,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.wrap}>
      <View style={styles.circle}>
        <Ionicons name={icon} size={38} color={colors.primary} />
      </View>
      <Txt variant="title" style={{ textAlign: 'center' }}>
        {title}
      </Txt>
      <Txt variant="caption" style={styles.text}>
        {text}
      </Txt>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 10, paddingVertical: 48, paddingHorizontal: 24 },
  circle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  text: { textAlign: 'center', fontSize: 15, maxWidth: 340, lineHeight: 21 },
});
