import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

/** Reloads when the user comes back to the screen. For data too costly to refresh on a timer. */
export function useReloadOnReturn(reload: () => void) {
  const seen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (seen.current) reload();
      seen.current = true;
    }, [reload]),
  );
}
