import { z } from 'zod';

/**
 * Server-only environment access. Nothing in here may be imported from a
 * client component: every value is either a secret or a server tuning knob.
 *
 * Missing optional keys are NOT an error — the affected provider reports
 * NOT_CONFIGURED and the pipeline continues with whatever else is available.
 */

const boolish = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === '') return def;
      return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
    });

const intish = (def: number, min = 0) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === '') return def;
      const n = Number.parseInt(v, 10);
      return Number.isFinite(n) && n >= min ? n : def;
    });

const trimmed = z
  .string()
  .optional()
  .transform((v) => {
    const s = (v ?? '').trim();
    return s === '' ? undefined : s;
  });

const schema = z.object({
  DATABASE_URL: trimmed,

  XAI_API_KEY: trimmed,
  XAI_MODEL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : 'grok-4.6')),
  XAI_BASE_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim().replace(/\/+$/, '') : 'https://api.x.ai/v1')),

  X_BEARER_TOKEN: trimmed,

  SOLANA_RPC_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : 'https://api.mainnet-beta.solana.com')),
  BASE_RPC_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : 'https://mainnet.base.org')),
  ROBINHOOD_RPC_URL: z
    .string()
    .optional()
    .transform((v) =>
      v && v.trim() !== '' ? v.trim() : 'https://rpc.mainnet.chain.robinhood.com',
    ),

  MORALIS_API_KEY: trimmed,
  BIRDEYE_API_KEY: trimmed,
  GMGN_API_BASE: trimmed,
  GMGN_API_KEY: trimmed,

  UPSTASH_REDIS_REST_URL: trimmed,
  UPSTASH_REDIS_REST_TOKEN: trimmed,

  SCANNER_ENABLED: boolish(true),
  DISCOVERY_INTERVAL_SECONDS: intish(600, 60),
  VERIFY_INTERVAL_SECONDS: intish(120, 20),
  MARKET_INTERVAL_SECONDS: intish(30, 5),
  MAX_ACTIVE_TRENDS: intish(120, 10),
  SNAPSHOT_RETENTION_HOURS: intish(72, 1),
  /**
   * Shared secret for POST /api/scan. Unset means the endpoint refuses every
   * request: triggering a scan spends provider quota, so it is never open.
   */
  SCAN_TOKEN: trimmed,
  ENABLED_CHAINS: z
    .string()
    .optional()
    .transform((v) => {
      const raw = (v ?? 'solana,base,robinhood')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const allowed = ['solana', 'base', 'robinhood'] as const;
      const picked = allowed.filter((c) => raw.includes(c));
      return picked.length > 0 ? picked : [...allowed];
    }),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      // Should be unreachable: every field is optional with a default. Fail
      // loudly rather than silently booting with a half-parsed config.
      throw new Error(`Invalid environment: ${parsed.error.message}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Test hook: forget the memoised parse so a changed process.env is picked up. */
export function resetEnvCache(): void {
  cached = undefined;
}
