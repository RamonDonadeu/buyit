import { Ionicons } from '@expo/vector-icons';
import { useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { TextField, type TextFieldHandle } from './text-field';
import { colors } from './theme';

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
  const input = useRef<TextFieldHandle>(null);
  const clear = () => {
    onChange('');
    input.current?.focus();
  };

  return (
    <View style={styles.row}>
      <TextField
        ref={input}
        style={styles.field}
        leading={<Ionicons name="search" size={20} color={colors.muted} />}
        placeholder={placeholder}
        accessibilityLabel={placeholder}
        value={value}
        onChangeText={onChange}
        returnKeyType="search"
        autoCorrect={false}
        trailing={
          value ? (
            <Pressable
              onPress={clear}
              style={({ pressed }) => [styles.clear, pressed && { opacity: 0.6 }]}
              accessibilityRole="button"
              accessibilityLabel="Borrar búsqueda"
            >
              <Ionicons name="close-circle" size={20} color={colors.muted} />
            </Pressable>
          ) : null
        }
      />
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, marginHorizontal: 16 },
  field: { flex: 1 },
  clear: { width: 44, height: 44, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
});
