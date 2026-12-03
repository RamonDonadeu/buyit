/**
 * Web app (PWA) install and update state. Pure: the browser wiring lives in lib/pwa.tsx.
 *
 * Install:
 *   waiting ──PROMPT_READY──▶ available ──PROMPT──▶ prompting ──ACCEPTED──▶ installed
 *      ▲                                                └──REJECTED──┐
 *      └─────────────────────────────────────────────────────────────┘
 *   iosManual (no prompt API: manual "Añadir a pantalla de inicio")
 *   any web state ──INSTALLED──▶ installed
 * "waiting" has no prompt (yet): many browsers never offer one, so it shows the browser-menu
 * instructions. A prompt can be shown once; after a rejection we wait for a new one.
 *
 * Update:
 *   current ──UPDATE_READY──▶ available ──APPLY──▶ applying   (the page reloads on the new version)
 */

export type InstallState =
  | { kind: 'unsupported' }
  | { kind: 'waiting' }
  | { kind: 'available' }
  | { kind: 'iosManual' }
  | { kind: 'prompting' }
  | { kind: 'installed' };

export type InstallEvent =
  | { type: 'PROMPT_READY' }
  | { type: 'PROMPT' }
  | { type: 'ACCEPTED' }
  | { type: 'REJECTED' }
  | { type: 'INSTALLED' };

export interface InstallEnv {
  /** Running as a web page at all (false on native). */
  web: boolean;
  /** Already launched from the home screen / as an installed app. */
  standalone: boolean;
  /** iOS / iPadOS browser, where installing is manual. */
  ios: boolean;
}

export function initialInstall(env: InstallEnv): InstallState {
  if (!env.web) return { kind: 'unsupported' };
  if (env.standalone) return { kind: 'installed' };
  return env.ios ? { kind: 'iosManual' } : { kind: 'waiting' };
}

export function installReducer(state: InstallState, event: InstallEvent): InstallState {
  if (state.kind === 'unsupported' || state.kind === 'installed') return state;
  if (event.type === 'INSTALLED') return { kind: 'installed' };
  switch (state.kind) {
    case 'waiting':
      return event.type === 'PROMPT_READY' ? { kind: 'available' } : state;
    case 'available':
      return event.type === 'PROMPT' ? { kind: 'prompting' } : state;
    case 'prompting':
      if (event.type === 'ACCEPTED') return { kind: 'installed' };
      if (event.type === 'REJECTED') return { kind: 'waiting' };
      return state;
    case 'iosManual':
      return state;
  }
}

/** There is a way to install right now: by prompt or by following manual instructions. */
export const canInstall = (s: InstallState) =>
  s.kind === 'waiting' || s.kind === 'available' || s.kind === 'iosManual';

export type UpdateState = { kind: 'current' } | { kind: 'available' } | { kind: 'applying' };
export type UpdateEvent = { type: 'UPDATE_READY' } | { type: 'APPLY' };

export function updateReducer(state: UpdateState, event: UpdateEvent): UpdateState {
  if (event.type === 'UPDATE_READY') return state.kind === 'current' ? { kind: 'available' } : state;
  return state.kind === 'available' ? { kind: 'applying' } : state;
}
