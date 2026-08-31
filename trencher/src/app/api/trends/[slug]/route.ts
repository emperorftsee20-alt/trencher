/**
 * GET /api/trends/[slug] — one trend with its full history: every measurement,
 * the market samples behind the growth percentages, per-token risk, and the
 * arbitrage read-out (analysis only — no route is ever built or signed here).
 */

import { boot, fail, ok } from '@/lib/api';
import { trendDetail } from '@/pipeline/view';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  boot();
  const { slug } = await context.params;
  const detail = trendDetail(slug);
  if (!detail) {
    return fail(404, `no evaluated trend for slug "${slug}"`, {
      hint: 'A candidate exists only after a discovery pass, and is evaluated only after verification.',
    });
  }
  return ok({ detail });
}
