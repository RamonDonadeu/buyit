import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { colors, fonts, radius } from './theme';

export function SearchBox({
  value,
  onChange,
  placeholder,
  trailing,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  /** Extra control shown to the right of the field (e.g. the Categorías button). */
  trailing?: ReactNode;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.search}>
        <Ionicons name="search" size={20} color={colors.muted} />
        <TextInput
          style={styles.input}
          placeholder={placeholder}
          placeholderTextColor={colors.faint}
          value={value}
          onChangeText={onChange}
          returnKeyType="search"
          autoCorrect={false}
        />
        {value ? (
          <Pressable onPress={() => onChange('')} hitSlop={10} accessibilityLabel="Borrar búsqueda">
            <Ionicons name="close-circle" size={20} color={colors.faint} />
          </Pressable>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, marginHorizontal: 16 },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    height: 48,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  input: { flex: 1, fontFamily: fonts.semibold, fontSize: 16, color: colors.text, height: '100%' },
});
