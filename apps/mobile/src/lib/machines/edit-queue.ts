/**
 * The changes made to the lists, sent one at a time in the order they were made.
 *
 *   waiting (the session is not confirmed) ──confirm──▶ sending ──▶ done / failed ──▶ next one
 *
 * An edit is sent once: a failure is reported, never retried, since the server may have applied it.
 * Closing (signed out, or another account) drops everything not sent yet, for good.
 */
export interface EditQueueEvents {
  failed: () => void;
  /** Nothing is left: the server has every change. */
  drained: () => void;
  /** How many of the edits made before the session was confirmed are not on the server yet. */
  held: (count: number) => void;
}

export function createEditQueue(events: EditQueueEvents) {
  const edits: { send: () => Promise<unknown>; early: boolean }[] = [];
  let state: 'waiting' | 'open' | 'closed' = 'waiting';
  let sending = false;

  const closed = () => state === 'closed';
  const report = () => events.held(edits.filter((e) => e.early).length);

  async function run() {
    if (sending) return;
    sending = true;
    while (state === 'open' && edits.length > 0) {
      await edits[0].send().catch(() => !closed() && events.failed());
      const { early } = edits.shift()!;
      if (closed()) break;
      if (early) report();
      if (edits.length === 0) events.drained();
    }
    sending = false;
  }

  return {
    /** Edits not confirmed by the server yet, including the one being sent. */
    pending: () => edits.length,
    add(send: () => Promise<unknown>) {
      if (closed()) return;
      edits.push({ send, early: state === 'waiting' });
      if (state === 'waiting') report();
      else run();
    },
    confirm() {
      if (state !== 'waiting') return;
      state = 'open';
      run();
    },
    close() {
      state = 'closed';
      edits.splice(sending ? 1 : 0);
    },
  };
}
