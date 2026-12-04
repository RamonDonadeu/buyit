import { useImperativeHandle, type ReactNode, type Ref } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

export interface FormHandle {
  submit: () => void;
}

export interface FormProps {
  ref?: Ref<FormHandle>;
  onSubmit: () => void;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

/** Fields that are submitted together. On web (form.web.tsx) it is a real form for password managers. */
export function Form({ ref, onSubmit, style, children }: FormProps) {
  useImperativeHandle(ref, () => ({ submit: onSubmit }), [onSubmit]);
  return <View style={style}>{children}</View>;
}
