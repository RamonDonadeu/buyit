import { describe, expect, it, vi } from 'vitest';
import { createEditQueue } from './edit-queue';

const settle = () => new Promise((r) => setTimeout(r));

function setup() {
  const sent: string[] = [];
  const events = { failed: vi.fn(), drained: vi.fn(), held: vi.fn() };
  const queue = createEditQueue(events);
  const edit = (name: string, answer: Promise<unknown> = Promise.resolve()) => () => {
    sent.push(name);
    return answer;
  };
  return { sent, events, queue, edit };
}

describe('edit queue', () => {
  it('holds the edits until the session is confirmed, then sends each once and in order', async () => {
    const { sent, events, queue, edit } = setup();
    for (const name of ['a', 'b', 'c']) queue.add(edit(name));
    await settle();
    expect(sent).toEqual([]);
    expect(queue.pending()).toBe(3);
    queue.confirm();
    queue.confirm();
    queue.add(edit('d'));
    await settle();
    expect(sent).toEqual(['a', 'b', 'c', 'd']);
    expect(queue.pending()).toBe(0);
    expect(events.drained).toHaveBeenCalledTimes(1);
  });

  it('waits for each answer before sending the next', async () => {
    const { sent, queue, edit } = setup();
    let answer = () => {};
    queue.confirm();
    queue.add(edit('a', new Promise<void>((r) => (answer = r))));
    queue.add(edit('b'));
    await settle();
    expect(sent).toEqual(['a']);
    expect(queue.pending()).toBe(2);
    answer();
    await settle();
    expect(sent).toEqual(['a', 'b']);
  });

  it('reports a failure, does not repeat the edit and goes on', async () => {
    const { sent, events, queue, edit } = setup();
    queue.confirm();
    queue.add(edit('a', Promise.reject(new Error('offline'))));
    queue.add(edit('b'));
    await settle();
    expect(sent).toEqual(['a', 'b']);
    expect(events.failed).toHaveBeenCalledTimes(1);
  });

  it('counts the held edits until they are on the server, and not the later ones', async () => {
    const { events, queue, edit } = setup();
    queue.add(edit('a'));
    queue.add(edit('b'));
    queue.confirm();
    queue.add(edit('c'));
    await settle();
    expect(events.held.mock.calls.map(([n]) => n)).toEqual([1, 2, 1, 0]);
  });

  it('never sends held edits after it is closed (signed out, or another account)', async () => {
    const { sent, events, queue, edit } = setup();
    queue.add(edit('a'));
    queue.close();
    queue.confirm();
    queue.add(edit('b'));
    await settle();
    expect(sent).toEqual([]);
    expect(events.drained).not.toHaveBeenCalled();
  });

  it('drops the rest when it is closed halfway', async () => {
    const { sent, events, queue, edit } = setup();
    let answer = () => {};
    queue.add(edit('a', new Promise<void>((r) => (answer = r))));
    queue.add(edit('b'));
    queue.confirm();
    queue.close();
    answer();
    await settle();
    expect(sent).toEqual(['a']);
    expect(events.drained).not.toHaveBeenCalled();
    expect(events.failed).not.toHaveBeenCalled();
  });
});
