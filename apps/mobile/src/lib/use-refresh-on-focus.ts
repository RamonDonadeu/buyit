import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';

const EVERY_MS = 15000;

/**
 * Keeps shared data fresh across household members while a screen is on display: reloads when the
 * screen or the app comes back, and every few seconds meanwhile. The first load is the caller's.
 */
export function useRefreshOnFocus(reload: () => void) {
  const seen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (seen.current) reload();
      seen.current = true;
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') reload();
      }, EVERY_MS);
      const app = AppState.addEventListener('change', (next) => next === 'active' && reload());
      return () => {
        clearInterval(timer);
        app.remove();
      };
    }, [reload]),
  );
}
