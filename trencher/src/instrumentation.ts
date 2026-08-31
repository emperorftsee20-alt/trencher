/**
 * Next.js instrumentation hook — runs once per server process, before the first
 * request. This is where the background scanner is started, so a deployed
 * instance begins working without waiting for someone to open the dashboard.
 *
 * Skipped during `next build`: the build imports server modules to trace them,
 * and a build must never burn provider quota or open a database connection.
 */

export async function register(): Promise<void> {
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { ensureScanner } = await import('./pipeline/scanner');
  ensureScanner();
}
