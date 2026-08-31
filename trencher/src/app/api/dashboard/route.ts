/**
 * GET /api/dashboard — the whole board in one payload.
 *
 * The UI polls this instead of fanning out to five endpoints, so every panel on
 * screen is guaranteed to describe the same instant.
 */

import { boot, ok } from '@/lib/api';
import { dashboardData } from '@/pipeline/view';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  boot();
  return ok({ dashboard: dashboardData() });
}
