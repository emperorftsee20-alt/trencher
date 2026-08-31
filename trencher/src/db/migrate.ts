/**
 * Migration runner: `npm run db:migrate`.
 *
 * Uses the SQL files produced by `npm run db:generate`, so the schema in
 * `schema.ts` is always the source of truth and nothing is applied implicitly at
 * runtime. Exits non-zero on failure so a deploy step can gate on it.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { logger } from '../lib/logger';

const log = logger('migrate');
const FOLDER = resolve(process.cwd(), 'drizzle');

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    log.error('DATABASE_URL is not set — nothing to migrate');
    process.exit(1);
  }
  if (!existsSync(FOLDER)) {
    log.error('no drizzle/ folder — run `npm run db:generate` first', { folder: FOLDER });
    process.exit(1);
  }

  const isNeon = /neon\.(tech|build)/i.test(url) || process.env.DB_DRIVER === 'neon';

  if (isNeon) {
    const [{ drizzle }, { neon }, { migrate }] = await Promise.all([
      import('drizzle-orm/neon-http'),
      import('@neondatabase/serverless'),
      import('drizzle-orm/neon-http/migrator'),
    ]);
    await migrate(drizzle(neon(url)), { migrationsFolder: FOLDER });
  } else {
    const [{ drizzle }, postgres, { migrate }] = await Promise.all([
      import('drizzle-orm/postgres-js'),
      import('postgres'),
      import('drizzle-orm/postgres-js/migrator'),
    ]);
    const sql = postgres.default(url, { max: 1, onnotice: () => {} });
    await migrate(drizzle(sql), { migrationsFolder: FOLDER });
    await sql.end({ timeout: 5 });
  }

  log.info('migrations applied');
}

main().catch((e: unknown) => {
  log.error('migration failed', { error: e instanceof Error ? e.message : String(e) });
  process.exit(1);
});
