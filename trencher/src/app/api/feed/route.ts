/**
 * GET /api/feed — the event stream the dashboard tails.
 *
 * Newest last, capped by `limit`. `severity=alert` narrows it to the transitions
 * worth waking someone for.
 */

import { boot, intParam, ok, strParam } from '@/lib/api';
import { feedEvents } from '@/pipeline/view';

export const dynamic = 'force-dynamic';

const SEVERITIES = ['info', 'notable', 'alert'] as const;

export async function GET(request: Request): Promise<Response> {
  boot();
  const params = new URL(request.url).searchParams;
  const limit = intParam(params.get('limit'), 60, { min: 1, max: 400 });
  const wanted = strParam(params.get('severity'))?.toLowerCase();
  const severity = SEVERITIES.find((s) => s === wanted);
  const slug = strParam(params.get('slug'));

  let events = feedEvents(limit);
  if (severity) events = events.filter((e) => e.severity === severity);
  if (slug) events = events.filter((e) => e.slug === slug);
  return ok({ count: events.length, events });
}
