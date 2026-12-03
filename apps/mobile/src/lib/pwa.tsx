import { createContext, useCallback, useContext, useEffect, useReducer, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import {
  canInstall,
  initialInstall,
  installReducer,
  updateReducer,
  type InstallState,
  type UpdateState,
} from './machines/pwa';

/** Chrome's BeforeInstallPromptEvent (not in the DOM typings). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface Window {
    /** Set by the inline script in public/index.html, which runs before the bundle loads. */
    __cestaInstallPrompt?: InstallPromptEvent | null;
  }
}

const isWeb = Platform.OS === 'web' && typeof window !== 'undefined';
const HINT_KEY = 'pwaInstallHintHiddenAt';
const HINT_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;
// Installed apps can stay open for days: look for a new deploy now and then, not only on launch.
const UPDATE_CHECK_MS = 60 * 60 * 1000;

function standalone(): boolean {
  if (!isWeb) return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true;
}

function ios(): boolean {
  if (!isWeb) return false;
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support gives it away.
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function hintHiddenRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(HINT_KEY));
    return !!at && Date.now() - at < HINT_SNOOZE_MS;
  } catch {
    return false;
  }
}

interface Pwa {
  install: InstallState;
  update: UpdateState;
  /** Show the browser's install dialog (only when `install.kind === 'available'`). */
  promptInstall: () => void;
  /** The one-off install hint banner; the profile screen keeps offering it regardless. */
  hintVisible: boolean;
  hideHint: () => void;
  /** Switch to the waiting version and reload. */
  applyUpdate: () => void;
}

const PwaContext = createContext<Pwa | null>(null);

export function PwaProvider({ children }: { children: ReactNode }) {
  const [install, dispatchInstall] = useReducer(installReducer, undefined, () =>
    initialInstall({ web: isWeb, standalone: standalone(), ios: ios() }),
  );
  const [update, dispatchUpdate] = useReducer(updateReducer, { kind: 'current' });
  const [hintHidden, setHintHidden] = useState(() => !isWeb || hintHiddenRecently());
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (!isWeb) return;
    const onPrompt = () => {
      if (window.__cestaInstallPrompt) dispatchInstall({ type: 'PROMPT_READY' });
    };
    const onInstalled = () => dispatchInstall({ type: 'INSTALLED' });
    onPrompt();
    window.addEventListener('cesta:installprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('cesta:installprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    // Only the production build has a service worker; the dev server must never be cached.
    if (!isWeb || __DEV__ || !('serviceWorker' in navigator)) return;
    const sw = navigator.serviceWorker;
    // With no controller this is the first install: activating it needs no reload.
    const hadController = !!sw.controller;
    let reloading = false;
    const onControllerChange = () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    };
    sw.addEventListener('controllerchange', onControllerChange);

    let timer: ReturnType<typeof setInterval> | undefined;
    let onVisible: (() => void) | undefined;
    sw.register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        const offer = (worker: ServiceWorker | null) => {
          if (!worker || !sw.controller) return;
          setWaitingWorker(worker);
          dispatchUpdate({ type: 'UPDATE_READY' });
        };
        offer(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed') offer(worker);
          });
        });
        const check = () => reg.update().catch(() => {});
        timer = setInterval(check, UPDATE_CHECK_MS);
        onVisible = () => {
          if (document.visibilityState === 'visible') check();
        };
        document.addEventListener('visibilitychange', onVisible);
      })
      .catch(() => {});

    return () => {
      sw.removeEventListener('controllerchange', onControllerChange);
      if (timer) clearInterval(timer);
      if (onVisible) document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const promptInstall = useCallback(() => {
    const event = window.__cestaInstallPrompt;
    if (!event || install.kind !== 'available') return;
    window.__cestaInstallPrompt = null;
    dispatchInstall({ type: 'PROMPT' });
    event
      .prompt()
      .then(() => event.userChoice)
      .then((choice) => dispatchInstall({ type: choice.outcome === 'accepted' ? 'ACCEPTED' : 'REJECTED' }))
      .catch(() => dispatchInstall({ type: 'REJECTED' }));
  }, [install.kind]);

  const hideHint = useCallback(() => {
    setHintHidden(true);
    try {
      localStorage.setItem(HINT_KEY, String(Date.now()));
    } catch {
      // Private mode or blocked storage: the hint just comes back next time.
    }
  }, []);

  const applyUpdate = useCallback(() => {
    if (!waitingWorker || update.kind !== 'available') return;
    dispatchUpdate({ type: 'APPLY' });
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  }, [waitingWorker, update.kind]);

  const hintVisible = !hintHidden && canInstall(install);

  return (
    <PwaContext.Provider value={{ install, update, promptInstall, hintVisible, hideHint, applyUpdate }}>
      {children}
    </PwaContext.Provider>
  );
}

export function usePwa(): Pwa {
  const ctx = useContext(PwaContext);
  if (!ctx) throw new Error('usePwa must be used inside PwaProvider');
  return ctx;
}
