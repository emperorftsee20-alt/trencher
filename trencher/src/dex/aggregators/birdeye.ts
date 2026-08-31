/**
 * Birdeye adapter — Solana trader depth.
 *
 * The aggregators report trade counts; Birdeye reports *unique wallets*, which is
 * the difference between 500 trades from one bot and 500 traders arriving. Used
 * to enrich the trader-growth side of on-chain confirmation.
 *
 * Optional: without BIRDEYE_API_KEY this reports NOT_CONFIGURED and the
 * trader-growth input falls back to buy/sell counts.
 */

import { z } from 'zod';
import { env } from '../../lib/env';
import { fetchJson } from '../../lib/http';
import { registerProvider } from '../../lib/health';

export const BIRDEYE = 'birdeye';
const BASE = 'https://public-api.birdeye.so';

export function registerBirdeye(): void {
  registerProvider({
    id: BIRDEYE,
    label: 'Birdeye (Solana depth)',
    kind: 'market-data',
    configured: env().BIRDEYE_API_KEY !== undefined,
    note: 'Set BIRDEYE_API_KEY for unique-wallet counts on Solana.',
    docs: 'https://docs.birdeye.so',
  });
}

const overviewSchema = z.object({
  success: z.boolean().optional(),
  data: z
    .object({
      uniqueWallet1h: z.number().nullable().optional(),
      uniqueWallet24h: z.number().nullable().optional(),
      trade1h: z.number().nullable().optional(),
      trade24h: z.number().nullable().optional(),
      holder: z.number().nullable().optional(),
      liquidity: z.union([z.string(), z.number(), z.null()]).optional(),
    })
    .passthrough()
    .nullable()
    .optional(),
});

export interface TraderDepth {
  uniqueWallets1h?: number;
  uniqueWallets24h?: number;
  trades1h?: number;
  trades24h?: number;
  holders?: number;
}

/** Solana only — Birdeye's other chains are not part of this app's chain set. */
export async function birdeyeTraders(address: string): Promise<TraderDepth | undefined> {
  const key = env().BIRDEYE_API_KEY;
  if (!key) return undefined;

  const res = await fetchJson({
    provider: BIRDEYE,
    url: `${BASE}/defi/token_overview?address=${encodeURIComponent(address)}`,
    headers: { 'X-API-KEY': key, 'x-chain': 'solana' },
    schema: overviewSchema,
    cacheKey: `birdeye:overview:${address}`,
    cacheTtlSeconds: 60,
    timeoutMs: 12_000,
    label: `${BIRDEYE}:token_overview`,
  });
  if (!res.ok || !res.data.data) return undefined;
  const d = res.data.data;
  return {
    uniqueWallets1h: d.uniqueWallet1h ?? undefined,
    uniqueWallets24h: d.uniqueWallet24h ?? undefined,
    trades1h: d.trade1h ?? undefined,
    trades24h: d.trade24h ?? undefined,
    holders: d.holder ?? undefined,
  };
}
