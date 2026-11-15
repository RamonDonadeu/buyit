import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { storage } from './storage';

export type Diet = 'none' | 'vegetarian' | 'vegan';

/** User preferences, stored on this device. */
export interface Settings {
  /** Hide products that don't fit this diet in Buscar, Ofertas and Categorías. */
  diet: Diet;
  /** Ask before "Devolver todo a la lista". */
  confirmUncheckAll: boolean;
  /** Ask before "Vaciar carrito". */
  confirmClearCart: boolean;
}

const DEFAULTS: Settings = { diet: 'none', confirmUncheckAll: true, confirmClearCart: true };
const KEY = 'settings';

interface Ctx {
  settings: Settings;
  setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

const SettingsContext = createContext<Ctx | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);

  useEffect(() => {
    storage
      .get(KEY)
      .then((v) => v && setSettings({ ...DEFAULTS, ...JSON.parse(v) }))
      .catch(() => {});
  }, []);

  const setSetting = useCallback<Ctx['setSetting']>((key, value) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      storage.set(KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  return <SettingsContext.Provider value={{ settings, setSetting }}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider');
  return ctx;
}

/** The diet to send to the API, or undefined when the user has none. */
export function useDietParam(): 'vegetarian' | 'vegan' | undefined {
  const { settings } = useSettings();
  return settings.diet === 'none' ? undefined : settings.diet;
}
