import { Ionicons } from '@expo/vector-icons';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Txt } from './text';
import { colors, fonts, radius, shadow, TAB_BAR_HEIGHT } from './theme';

type Show = (message: string, icon?: keyof typeof Ionicons.glyphMap) => void;
const ToastContext = createContext<Show>(() => {});

/** Small confirmation snackbar ("Leche añadida a Compra semanal"). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<{ text: string; icon: keyof typeof Ionicons.glyphMap } | null>(null);
  const anim = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const native = Platform.OS !== 'web';
  const insets = useSafeAreaInsets();

  const show = useCallback<Show>(
    (text, icon = 'checkmark-circle') => {
      setMsg({ text, icon });
      if (timer.current) clearTimeout(timer.current);
      Animated.spring(anim, { toValue: 1, useNativeDriver: native, friction: 7 }).start();
      timer.current = setTimeout(() => {
        Animated.timing(anim, { toValue: 0, duration: 180, useNativeDriver: native }).start(() => setMsg(null));
      }, 1800);
    },
    [anim, native],
  );

  return (
    <ToastContext.Provider value={show}>
      <View style={{ flex: 1 }}>
        {children}
        {msg && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.toast,
              { bottom: insets.bottom + TAB_BAR_HEIGHT + 32 },
              {
                opacity: anim,
                transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [20, 0] }) }],
              },
            ]}
          >
            <Ionicons name={msg.icon} size={20} color={colors.accent} />
            <Txt style={styles.text} numberOfLines={2}>
              {msg.text}
            </Txt>
          </Animated.View>
        )}
      </View>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignSelf: 'center',
    maxWidth: 520,
    marginHorizontal: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.text,
    borderRadius: radius.md,
    paddingVertical: 12,
    paddingHorizontal: 16,
    ...shadow,
  },
  text: { color: colors.white, fontFamily: fonts.bold, flex: 1 },
});
