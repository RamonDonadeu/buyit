/**
 * Copying the previous week onto the one on screen.
 *
 *   idle ──START──▶ copying(fill)                          (an empty week: nothing to ask)
 *   idle ──START──▶ choosing ──FILL──▶ copying(fill)
 *                      └──REPLACE──▶ confirming ──CONFIRM──▶ copying(replace)
 *   copying ──DONE──▶ idle      copying ──FAIL──▶ failed ──RETRY──▶ copying
 *   choosing / confirming / failed ──CANCEL──▶ idle
 *
 * A copy chosen in the sheet (fill or retry) runs with the sheet still up (`inSheet`): closing it at
 * once would let a second tap land on whatever is underneath.
 */
export type Copy =
  | { status: 'idle' }
  | { status: 'choosing' }
  | { status: 'confirming' }
  | { status: 'copying'; replace: boolean; inSheet: boolean }
  | { status: 'failed'; replace: boolean };

export type CopyEvent =
  | { type: 'START'; planned: boolean }
  | { type: 'FILL' }
  | { type: 'REPLACE' }
  | { type: 'CONFIRM' }
  | { type: 'RETRY' }
  | { type: 'DONE' }
  | { type: 'FAIL' }
  | { type: 'CANCEL' };

export function copyReducer(state: Copy, event: CopyEvent): Copy {
  switch (event.type) {
    case 'START':
      if (state.status !== 'idle') return state;
      return event.planned ? { status: 'choosing' } : { status: 'copying', replace: false, inSheet: false };
    case 'FILL':
      return state.status === 'choosing' ? { status: 'copying', replace: false, inSheet: true } : state;
    case 'REPLACE':
      return state.status === 'choosing' ? { status: 'confirming' } : state;
    case 'CONFIRM':
      return state.status === 'confirming' ? { status: 'copying', replace: true, inSheet: false } : state;
    case 'RETRY':
      return state.status === 'failed' ? { status: 'copying', replace: state.replace, inSheet: true } : state;
    case 'DONE':
      return state.status === 'copying' ? { status: 'idle' } : state;
    case 'FAIL':
      return state.status === 'copying' ? { status: 'failed', replace: state.replace } : state;
    case 'CANCEL':
      return state.status === 'copying' ? state : { status: 'idle' };
  }
}

export function copyMessage(result: { copied: number; previousEmpty: boolean }): string {
  if (result.previousEmpty) return 'La semana anterior está vacía: no hay nada que copiar';
  if (result.copied === 0) return 'No quedaba ningún hueco que rellenar';
  return result.copied === 1 ? '1 plato copiado' : `${result.copied} platos copiados`;
}
