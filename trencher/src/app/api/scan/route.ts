/**
 * GET  /api/scan  — scanner status (phases, intervals, last errors).
 * POST /api/scan  — force one full pass.
 *
 * The POST is gated on `SCAN_TOKEN` because a manual pass spends real provider
 * quota (X API and xAI both bill per call). With the variable unset the endpoint
 * refuses everything: an open trigger is a free way for a stranger to burn the
 * account's rate limit.
 */

import { boot, fail, ok } from '@/lib/api';
import { env } from '@/lib/env';
import { scanOnce, scannerStatus } from '@/pipeline/scanner';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  boot();
  return ok({ scanner: scannerStatus() });
}

function authorized(request: Request): boolean {
  const expected = env().SCAN_TOKEN;
  if (!expected) return false;
  const header = request.headers.get('authorization') ?? '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const token = bearer || (request.headers.get('x-scan-token') ?? '').trim();
  // Constant-time-ish: compare full strings only when lengths agree.
  if (token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i += 1) diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export async function POST(request: Request): Promise<Response> {
  boot();
  if (!authorized(request)) {
    return fail(401, 'SCAN_TOKEN required', {
      hint: env().SCAN_TOKEN
        ? 'Send it as `Authorization: Bearer <token>` or `x-scan-token`.'
        : 'SCAN_TOKEN is unset, so this endpoint is closed by design.',
    });
  }
  const started = Date.now();
  const phases = await scanOnce();
  return ok({ phases, durationMs: Date.now() - started, scanner: scannerStatus() });
}
