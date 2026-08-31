/**
 * GET /api/providers — every external integration and its live status.
 *
 * This is the endpoint that keeps the product honest: a missing key shows up as
 * NOT_CONFIGURED with the variable to set, never as a zero.
 */

import { boot, ok } from '@/lib/api';
import { providerHealth } from '@/pipeline/view';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  boot();
  return ok(providerHealth());
}
