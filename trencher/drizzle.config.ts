import type { Config } from 'drizzle-kit';

export default {
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    // drizzle-kit only needs this for `push`/`introspect`; `generate` works offline.
    url: process.env.DATABASE_URL ?? 'postgres://localhost:5432/postgres',
  },
  strict: true,
  verbose: true,
} satisfies Config;
