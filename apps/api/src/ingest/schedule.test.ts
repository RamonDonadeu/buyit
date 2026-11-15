import { describe, expect, it } from 'vitest';
import { scheduleIngest } from './schedule.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('scheduleIngest', () => {
  it('is disabled with "off"', () => {
    expect(scheduleIngest('off', 'Europe/Madrid', async () => {}, () => {})).toBeNull();
  });

  it('computes the next daily run in Madrid time', () => {
    const cron = scheduleIngest('0 6 * * *', 'Europe/Madrid', async () => {}, () => {})!;
    const next = cron.nextRun()!;
    cron.stop();
    const madridHour = Number(
      new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(next),
    );
    expect(madridHour).toBe(6);
  });

  it('rejects an invalid pattern', () => {
    expect(() => scheduleIngest('every day', 'Europe/Madrid', async () => {}, () => {})).toThrow();
  });

  it('runs the job and never overlaps a run that is still going', async () => {
    let running = 0;
    let maxConcurrent = 0;
    let runs = 0;
    // Fires every second; each run takes 1.5 s, so the next tick must be skipped.
    const cron = scheduleIngest(
      '* * * * * *',
      'Europe/Madrid',
      async () => {
        running++;
        runs++;
        maxConcurrent = Math.max(maxConcurrent, running);
        await sleep(1500);
        running--;
      },
      () => {},
    )!;
    await sleep(4200);
    cron.stop();
    expect(runs).toBeGreaterThanOrEqual(1);
    expect(maxConcurrent).toBe(1);
  }, 10_000);
});
