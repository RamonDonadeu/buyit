import { Cron } from 'croner';

/**
 * Runs `job` on a cron schedule (e.g. "0 6 * * *" = every day at 06:00) in the given timezone.
 * A run that is still going when the next one is due is skipped, never overlapped.
 * Returns null when disabled with "off" / empty.
 */
export function scheduleIngest(
  pattern: string,
  timezone: string,
  job: () => Promise<unknown>,
  log: (msg: string) => void = console.log,
): Cron | null {
  if (!pattern || pattern === 'off') {
    log('[ingest] scheduled catalog refresh is off');
    return null;
  }
  const cron = new Cron(pattern, { timezone, protect: true, name: 'ingest' }, async () => {
    const started = Date.now();
    log('[ingest] scheduled catalog refresh started');
    try {
      await job();
      log(`[ingest] scheduled catalog refresh finished in ${Math.round((Date.now() - started) / 1000)}s`);
    } catch (e) {
      log(`[ingest] scheduled catalog refresh failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  log(`[ingest] next catalog refresh: ${cron.nextRun()?.toISOString()} (${pattern}, ${timezone})`);
  return cron;
}
