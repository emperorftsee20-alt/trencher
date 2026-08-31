/**
 * Database access.
 *
 * Two drivers, one interface:
 *  - `neon-http` (default when DATABASE_URL points at Neon, or DB_DRIVER=neon):
 *    pure `fetch`, so it works unchanged inside Cloudflare Workers.
 *  - `postgres-js` over TCP for a local/Replit Postgres. Imported dynamically so
 *    the Workers bundle never pulls in `node:net`.
 *
 * DATABASE_URL is optional. When it is absent `db()` returns undefined and the
 * pipeline runs in memory-only mode — the dashboard still works, history and
 * persistence do not. Every caller must handle `undefined`.
 */

import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http';
import { neon } from '@neondatabase/serverless';
import { logger } from '../lib/logger';
import * as schema from './schema';

const log = logger('db');

export type Database = ReturnType<typeof drizzleNeon<typeof schema>>;

let instance: Database | undefined;
let attempted = false;
let mode: 'neon' | 'postgres' | 'none' = 'none';

function isNeonUrl(url: string): boolean {
  return /neon\.(tech|build)|\bneon\b/i.test(url) || /sslmode=require/i.test(url);
}

function driverChoice(url: string): 'neon' | 'postgres' {
  const forced = process.env.DB_DRIVER?.trim().toLowerCase();
  if (forced === 'neon' || forced === 'postgres') return forced;
  // Workers has no TCP sockets, so HTTP is the only option there.
  if (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers') {
    return 'neon';
  }
  return isNeonUrl(url) ? 'neon' : 'postgres';
}

/**
 * Resolve the database handle. Safe to call on every request: the client is
 * memoised and a missing/broken URL is reported once, then treated as "no db".
 */
export async function db(): Promise<Database | undefined> {
  if (attempted) return instance;
  attempted = true;

  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    log.info('DATABASE_URL not set — running without persistence');
    return undefined;
  }

  try {
    if (driverChoice(url) === 'neon') {
      instance = drizzleNeon(neon(url), { schema });
      mode = 'neon';
    } else {
      const [{ drizzle: drizzlePg }, postgres] = await Promise.all([
        import('drizzle-orm/postgres-js'),
        import('postgres'),
      ]);
      const sql = postgres.default(url, { max: 3, idle_timeout: 20, connect_timeout: 10 });
      instance = drizzlePg(sql, { schema }) as unknown as Database;
      mode = 'postgres';
    }
    log.info('database ready', { driver: mode });
  } catch (e) {
    log.error('database init failed — continuing without persistence', {
      error: e instanceof Error ? e.message : String(e),
    });
    instance = undefined;
  }
  return instance;
}

export function dbMode(): 'neon' | 'postgres' | 'none' {
  return mode;
}

/** Test hook. */
export function resetDb(): void {
  instance = undefined;
  attempted = false;
  mode = 'none';
}

export { schema };
