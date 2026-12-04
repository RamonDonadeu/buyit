import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/** Native: the root KeyboardAvoidingView makes room; screens only need to know it is open. */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setOpen(true));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}

/** Web only, see keyboard.web.ts. */
export function useViewportKeyboard(): void {}

/** Web only: marks a field and its submit button as a block to keep in view together. */
export const keyboardGroup: object = {};

/** Web only: pressing this does not take the focus from the field, so the keyboard stays. */
export const keepKeyboard: object = {};
