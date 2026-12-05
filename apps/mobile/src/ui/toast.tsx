import { Ionicons } from '@expo/vector-icons';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Animated, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Txt } from './text';
import { colors, fonts, radius, shadow, TAB_BAR_HEIGHT } from './theme';

/** An optional shortcut offered by a toast; it must also be reachable some other way. */
interface Action {
  label: string;
  onPress: () => void;
}
type Show = (message: string, icon?: keyof typeof Ionicons.glyphMap, action?: Action) => void;
const ToastContext = createContext<Show>(() => {});

/** Small confirmation snackbar ("Leche añadida a Compra semanal"). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<{ text: string; icon: keyof typeof Ionicons.glyphMap; action?: Action } | null>(null);
  const anim = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const native = Platform.OS !== 'web';
  const insets = useSafeAreaInsets();

  const show = useCallback<Show>(
    (text, icon = 'checkmark-circle', action) => {
      setMsg({ text, icon, action });
      if (timer.current) clearTimeout(timer.current);
      Animated.spring(anim, { toValue: 1, useNativeDriver: native, friction: 7 }).start();
      timer.current = setTimeout(() => {
        Animated.timing(anim, { toValue: 0, duration: 180, useNativeDriver: native }).start(() => setMsg(null));
      }, action ? 5000 : 1800);
    },
    [anim, native],
  );

  return (
    <ToastContext.Provider value={show}>
      <View style={{ flex: 1 }}>
        {children}
        {msg && (
          <Animated.View
            pointerEvents={msg.action ? 'box-none' : 'none'}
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
            {msg.action && (
              <Pressable
                onPress={() => {
                  setMsg(null);
                  msg.action?.onPress();
                }}
                style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}
                accessibilityRole="button"
              >
                <Txt style={styles.actionText}>{msg.action.label}</Txt>
              </Pressable>
            )}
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
  action: { minHeight: 44, marginVertical: -10, paddingHorizontal: 8, justifyContent: 'center' },
  actionText: { color: colors.accent, fontFamily: fonts.black },
});
