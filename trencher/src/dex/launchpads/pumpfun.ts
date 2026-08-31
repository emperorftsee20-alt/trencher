/**
 * Pump.fun launchpad adapter, via Moralis' Solana Gateway.
 *
 * Why a launchpad feed at all: a meme token exists on pump.fun before it has a
 * tradeable pool, so the aggregators cannot see it yet. This is the earliest
 * possible on-chain signal that someone has tokenized a trend.
 *
 * Endpoints (require MORALIS_API_KEY):
 *   GET /token/mainnet/exchange/pumpfun/new
 *   GET /token/mainnet/exchange/pumpfun/bonding
 *   GET /token/mainnet/exchange/pumpfun/graduated
 *
 * Without a key this reports NOT_CONFIGURED and returns nothing; DexScreener and
 * GeckoTerminal still cover pumpfun/pumpswap pairs once a pool exists.
 */

import { z } from 'zod';
import { env } from '../../lib/env';
import { fetchJson } from '../../lib/http';
import { registerProvider } from '../../lib/health';
import { num, unique } from '../../lib/util';
import type { NormalizedMarket, NormalizedToken } from '../../lib/types';

export const PUMPFUN = 'moralis-pumpfun';
const BASE = 'https://solana-gateway.moralis.io/token/mainnet/exchange/pumpfun';

export function registerPumpfun(): void {
  registerProvider({
    id: PUMPFUN,
    label: 'Pump.fun (Moralis)',
    kind: 'launchpad',
    configured: env().MORALIS_API_KEY !== undefined,
    note: 'Set MORALIS_API_KEY for pre-pool launch detection.',
    docs: 'https://docs.moralis.com/web3-data-api/solana',
  });
}

const rowSchema = z
  .object({
    tokenAddress: z.string(),
    name: z.string().optional(),
    symbol: z.string().optional(),
    logo: z.string().nullable().optional(),
    decimals: z.union([z.string(), z.number()]).optional(),
    priceUsd: z.union([z.string(), z.number(), z.null()]).optional(),
    liquidity: z.union([z.string(), z.number(), z.null()]).optional(),
    fullyDilutedValuation: z.union([z.string(), z.number(), z.null()]).optional(),
    createdAt: z.string().nullable().optional(),
  })
  .passthrough();

const listSchema = z.union([
  z.object({ result: z.array(rowSchema) }),
  z.array(rowSchema),
]);

export type PumpfunFeed = 'new' | 'bonding' | 'graduated';

/**
 * Launchpad rows as `NormalizedMarket` so token resolution can treat them like
 * any other venue. `dex` is `pumpfun-<feed>` and liquidity may be 0 — a bonding
 * curve is not a pool, and pretending otherwise would corrupt the risk view.
 */
export async function pumpfunFeed(feed: PumpfunFeed): Promise<NormalizedMarket[]> {
  const key = env().MORALIS_API_KEY;
  if (!key) return [];

  const res = await fetchJson({
    provider: PUMPFUN,
    url: `${BASE}/${feed}?limit=100`,
    headers: { 'X-API-Key': key },
    schema: listSchema,
    cacheKey: `pumpfun:${feed}`,
    cacheTtlSeconds: 45,
    timeoutMs: 12_000,
    label: `${PUMPFUN}:${feed}`,
  });
  if (!res.ok) return [];

  const rows = Array.isArray(res.data) ? res.data : res.data.result;
  const now = Date.now();
  const markets: NormalizedMarket[] = [];

  for (const row of rows) {
    const createdAt = row.createdAt ? Date.parse(row.createdAt) : undefined;
    const token: NormalizedToken = {
      chain: 'solana',
      address: row.tokenAddress,
      symbol: (row.symbol ?? '').trim(),
      name: (row.name ?? '').trim(),
      decimals: num(row.decimals),
      imageUrl: row.logo ?? undefined,
      createdAt: Number.isFinite(createdAt) ? createdAt : undefined,
    };
    markets.push({
      chain: 'solana',
      dex: `pumpfun-${feed}`,
      // A bonding-curve token has no pair address; the mint identifies it.
      pairAddress: row.tokenAddress,
      baseToken: token,
      quoteSymbol: 'SOL',
      priceUsd: num(row.priceUsd),
      liquidityUsd: num(row.liquidity),
      fdvUsd: num(row.fullyDilutedValuation),
      pairCreatedAt: Number.isFinite(createdAt) ? createdAt : undefined,
      source: PUMPFUN,
      url: `https://pump.fun/coin/${row.tokenAddress}`,
      timestamp: now,
    });
  }
  return unique(markets, (m) => m.baseToken.address);
}

/** All three feeds merged — the full launchpad picture in one call site. */
export async function pumpfunRecent(): Promise<NormalizedMarket[]> {
  const feeds: PumpfunFeed[] = ['new', 'bonding', 'graduated'];
  const results = await Promise.all(feeds.map((f) => pumpfunFeed(f)));
  return unique(results.flat(), (m) => m.baseToken.address);
}
