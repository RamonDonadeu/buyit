import { useImperativeHandle, useRef } from 'react';
import { View } from 'react-native';
import type { FormProps } from './form';

export type { FormHandle, FormProps } from './form';

/** A real <form> with a submit button: browsers need both to offer filling and saving credentials. */
export function Form({ ref, onSubmit, style, children }: FormProps) {
  const form = useRef<HTMLFormElement>(null);
  useImperativeHandle(ref, () => ({ submit: () => form.current?.requestSubmit() }), []);

  return (
    <form
      ref={form}
      noValidate
      style={{ display: 'contents' }}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <View style={style}>{children}</View>
      <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
    </form>
  );
}
