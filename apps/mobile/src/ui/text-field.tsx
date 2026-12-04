import { useImperativeHandle, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  Platform,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { colors, fonts, radius } from './theme';

export type TextFieldHandle = ComponentRef<typeof TextInput>;

export type TextFieldProps = Omit<TextInputProps, 'style'> & {
  ref?: Ref<TextFieldHandle>;
  /** Content inside the field, before and after the text (icons, buttons). */
  leading?: ReactNode;
  trailing?: ReactNode;
  /** The rounded box that is drawn around everything. */
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
};

/**
 * Every text field of the app: a rounded box that holds the input and its icons or buttons, with one
 * focus ring around the whole box. Tapping any part of it that is not a button focuses the input.
 */
export function TextField({ ref, leading, trailing, style, inputStyle, onFocus, onBlur, ...input }: TextFieldProps) {
  const inner = useRef<TextFieldHandle>(null);
  const [focused, setFocused] = useState(false);
  useImperativeHandle(ref, () => inner.current!, []);

  // On web a <label> focuses its input natively, which also opens the keyboard on iOS and never
  // closes it first; react-native-web renders one for this role.
  const tapToFocus: ViewProps =
    Platform.OS === 'web'
      ? ({ accessibilityRole: 'label' } as object)
      : { onStartShouldSetResponder: () => true, onResponderRelease: () => inner.current?.focus() };

  return (
    <View {...tapToFocus} style={[styles.box, style, focused && styles.focused]}>
      {leading}
      <TextInput
        placeholderTextColor={colors.faint}
        {...input}
        ref={inner}
        style={[styles.input, inputStyle]}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
      />
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 14,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    // The width stays the same when focused so nothing moves; the ring is a shadow, outside layout.
    borderWidth: 2,
    borderColor: colors.border,
    ...Platform.select({ web: { cursor: 'text' } as object }),
  },
  focused: { borderColor: colors.primary, borderStyle: 'solid', boxShadow: `0px 0px 0px 3px ${colors.focusHalo}` },
  input: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    padding: 0,
    fontFamily: fonts.semibold,
    // Under 16px Safari on iPhone zooms the page when the field is focused.
    fontSize: 16,
    color: colors.text,
    // The box draws the focus ring, so the browser's own outline on the inner <input> is removed.
    ...Platform.select({ web: { outlineStyle: 'none' } as object }),
  },
});
