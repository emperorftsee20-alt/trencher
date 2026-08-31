/**
 * Snapshot retention.
 *
 * The snapshot tables are append-only and grow with every market tick — at the
 * default 30s interval that is ~2,880 rows/day per tracked token. Beyond the
 * retention window the raw rows are downsampled to one per hour per series
 * (which is all the velocity charts need) and older analytics rows are dropped.
 *
 * Downsampling keeps the *earliest* row in each hour bucket so the retained
 * series stays a real measurement rather than an average of measurements.
 */

import { sql } from 'drizzle-orm';
import { db } from './index';
import { env } from '../lib/env';
import { errorMessage, logger } from '../lib/logger';

const log = logger('retention');

export interface RetentionResult {
  ran: boolean;
  marketSnapshotsDeleted: number;
  socialSnapshotsDeleted: number;
  feedEventsDeleted: number;
  scanRunsDeleted: number;
  trendScoresDeleted: number;
}

const EMPTY: RetentionResult = {
  ran: false,
  marketSnapshotsDeleted: 0,
  socialSnapshotsDeleted: 0,
  feedEventsDeleted: 0,
  scanRunsDeleted: 0,
  trendScoresDeleted: 0,
};

function rowCount(result: unknown): number {
  if (result && typeof result === 'object') {
    const anyResult = result as { rowCount?: number; count?: number; length?: number };
    if (typeof anyResult.rowCount === 'number') return anyResult.rowCount;
    if (typeof anyResult.count === 'number') return anyResult.count;
    if (typeof anyResult.length === 'number') return anyResult.length;
  }
  return 0;
}

export async function runRetention(): Promise<RetentionResult> {
  const d = await db();
  if (!d) {
    log.info('no database configured — retention skipped');
    return EMPTY;
  }

  const hours = env().SNAPSHOT_RETENTION_HOURS;
  const cutoff = sql.raw(`now() - interval '${hours} hours'`);
  // Events and scan runs are operational history; keep them longer than raw
  // snapshots but not forever.
  const longCutoff = sql.raw(`now() - interval '${hours * 4} hours'`);

  try {
    const market = await d.execute(sql`
      delete from market_snapshots
      where captured_at < ${cutoff}
        and id not in (
          select min(id) from market_snapshots
          where captured_at < ${cutoff}
          group by chain_id, address, pair_address, date_trunc('hour', captured_at)
        )
    `);

    const social = await d.execute(sql`
      delete from social_snapshots
      where captured_at < ${cutoff}
        and id not in (
          select min(id) from social_snapshots
          where captured_at < ${cutoff}
          group by slug, "window", date_trunc('hour', captured_at)
        )
    `);

    const scores = await d.execute(sql`
      delete from trend_scores
      where captured_at < ${cutoff}
        and id not in (
          select min(id) from trend_scores
          where captured_at < ${cutoff}
          group by slug, date_trunc('hour', captured_at)
        )
    `);

    const events = await d.execute(sql`delete from feed_events where at < ${longCutoff}`);
    const runs = await d.execute(sql`delete from scan_runs where started_at < ${longCutoff}`);

    const result: RetentionResult = {
      ran: true,
      marketSnapshotsDeleted: rowCount(market),
      socialSnapshotsDeleted: rowCount(social),
      trendScoresDeleted: rowCount(scores),
      feedEventsDeleted: rowCount(events),
      scanRunsDeleted: rowCount(runs),
    };
    log.info('retention complete', { hours, ...result });
    return result;
  } catch (e) {
    log.error('retention failed', { error: errorMessage(e) });
    return EMPTY;
  }
}
