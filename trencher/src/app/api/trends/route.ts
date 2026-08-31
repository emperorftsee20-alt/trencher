/**
 * GET /api/trends — the ranked board.
 *
 * Filters are additive and all optional: `stage`, `actionable=1`, `tokenized=1`,
 * `minScore`, `q`, `limit`. When the result is empty and a research provider is
 * unavailable, `blockers` says so — an empty list must never be read as "nothing
 * is trending".
 */

import { boot, boolParam, intParam, numParam, ok, strParam } from '@/lib/api';
import { STAGE_ORDER } from '@/scoring/stage';
import type { TrendStage } from '@/lib/types';
import { blockers, filterTrends } from '@/pipeline/view';

export const dynamic = 'force-dynamic';

function stageParam(raw: string | null): TrendStage | undefined {
  const value = (raw ?? '').trim().toUpperCase();
  return STAGE_ORDER.find((s) => s === value);
}

export async function GET(request: Request): Promise<Response> {
  boot();
  const params = new URL(request.url).searchParams;
  const items = filterTrends({
    stage: stageParam(params.get('stage')),
    actionable: boolParam(params.get('actionable')),
    tokenized: boolParam(params.get('tokenized')),
    minScore: numParam(params.get('minScore')),
    query: strParam(params.get('q')),
    limit: intParam(params.get('limit'), 50, { min: 1, max: 500 }),
  });
  return ok({
    count: items.length,
    items,
    blockers: items.length === 0 ? blockers() : [],
  });
}
