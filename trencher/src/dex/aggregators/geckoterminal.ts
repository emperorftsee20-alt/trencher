/**
 * GeckoTerminal adapter — the second, independent market source.
 *
 * Documented, key-free endpoints (verified live before wiring):
 *   GET /networks                                 — network slugs
 *   GET /networks/{net}/dexes                     — DEX list per chain
 *   GET /networks/{net}/new_pools?include=...     — newest pools
 *   GET /networks/{net}/trending_pools?duration=  — trending pools
 *   GET /networks/{net}/tokens/{addr}/pools       — all pools for a token
 *   GET /search/pools?query=                      — cross-network pool search
 *
 * It is deliberately not a drop-in clone of DexScreener: it reports unique
 * buyers/sellers, which DexScreener does not, and that feeds the trader-growth
 * component of the score.
 *
 * The public tier is rate limited (~30 req/min) and returns 429 quickly, so
 * every call is cached and `Accept` pins the documented API version.
 */

import { z } from 'zod';
import { fetchJson } from '../../lib/http';
import { registerProvider } from '../../lib/health';
import { num, unique } from '../../lib/util';
import type { ChainId, NormalizedMarket, NormalizedToken } from '../../lib/types';
import { chainInfo, normalizeAddress } from '../../chains/registry';

export const GECKOTERMINAL = 'geckoterminal';
const BASE = 'https://api.geckoterminal.com/api/v2';
const HEADERS = { accept: 'application/json;version=20230302' };

export function registerGeckoterminal(): void {
  registerProvider({
    id: GECKOTERMINAL,
    label: 'GeckoTerminal',
    kind: 'market-data',
    configured: true,
    note: 'Public API, ~30 req/min per IP.',
    docs: 'https://www.geckoterminal.com/dex-api',
  });
}

const windowed = z.record(z.string(), z.union([z.string(), z.number(), z.null()])).optional();

const poolSchema = z.object({
  id: z.string(),
  type: z.literal('pool'),
  attributes: z.object({
    address: z.string(),
    name: z.string().optional(),
    pool_created_at: z.string().nullable().optional(),
    base_token_price_usd: z.union([z.string(), z.number(), z.null()]).optional(),
    fdv_usd: z.union([z.string(), z.number(), z.null()]).optional(),
    market_cap_usd: z.union([z.string(), z.number(), z.null()]).optional(),
    reserve_in_usd: z.union([z.string(), z.number(), z.null()]).optional(),
    price_change_percentage: windowed,
    volume_usd: windowed,
    transactions: z
      .record(
        z.string(),
        z
          .object({
            buys: z.number().optional(),
            sells: z.number().optional(),
            buyers: z.number().nullable().optional(),
            sellers: z.number().nullable().optional(),
          })
          .partial(),
      )
      .optional(),
  }),
  relationships: z
    .object({
      base_token: z.object({ data: z.object({ id: z.string() }) }).optional(),
      quote_token: z.object({ data: z.object({ id: z.string() }) }).optional(),
      dex: z.object({ data: z.object({ id: z.string() }) }).optional(),
    })
    .partial()
    .optional(),
});

const includedSchema = z.array(
  z.object({
    id: z.string(),
    type: z.string(),
    attributes: z.record(z.string(), z.unknown()),
  }),
);

const poolListSchema = z.object({
  data: z.array(poolSchema),
  included: includedSchema.optional(),
});

const dexListSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), attributes: z.object({ name: z.string().optional() }).optional() }),
  ),
});

type Pool = z.infer<typeof poolSchema>;

/** GeckoTerminal ids look like `base_0xabc…`; strip the network prefix. */
function addressFromId(id: string): string {
  const idx = id.indexOf('_');
  return idx === -1 ? id : id.slice(idx + 1);
}

interface Lookup {
  tokens: Map<string, { symbol: string; name: string; decimals?: number; imageUrl?: string }>;
  dexes: Map<string, string>;
}

function buildLookup(included: z.infer<typeof includedSchema> | undefined): Lookup {
  const tokens = new Map<string, { symbol: string; name: string; decimals?: number; imageUrl?: string }>();
  const dexes = new Map<string, string>();
  for (const row of included ?? []) {
    if (row.type === 'token') {
      tokens.set(row.id, {
        symbol: String(row.attributes.symbol ?? ''),
        name: String(row.attributes.name ?? ''),
        decimals: typeof row.attributes.decimals === 'number' ? row.attributes.decimals : undefined,
        imageUrl:
          typeof row.attributes.image_url === 'string' ? row.attributes.image_url : undefined,
      });
    } else if (row.type === 'dex') {
      dexes.set(row.id, String(row.attributes.name ?? row.id));
    }
  }
  return { tokens, dexes };
}

function toMarket(pool: Pool, chain: ChainId, lookup: Lookup): NormalizedMarket | undefined {
  const baseId = pool.relationships?.base_token?.data.id;
  if (!baseId) return undefined;
  const address = normalizeAddress(chain, addressFromId(baseId));
  const meta = lookup.tokens.get(baseId);
  const quoteId = pool.relationships?.quote_token?.data.id;
  const quoteMeta = quoteId ? lookup.tokens.get(quoteId) : undefined;
  const dexId = pool.relationships?.dex?.data.id ?? 'unknown';
  const a = pool.attributes;
  const createdAt = a.pool_created_at ? Date.parse(a.pool_created_at) : undefined;

  const token: NormalizedToken = {
    chain,
    address,
    symbol: meta?.symbol ?? '',
    name: meta?.name ?? a.name ?? '',
    decimals: meta?.decimals,
    imageUrl: meta?.imageUrl,
    createdAt: Number.isFinite(createdAt) ? createdAt : undefined,
  };

  return {
    chain,
    dex: dexId,
    pairAddress: a.address,
    baseToken: token,
    quoteSymbol: quoteMeta?.symbol ?? chainInfo(chain).nativeSymbol,
    priceUsd: num(a.base_token_price_usd),
    liquidityUsd: num(a.reserve_in_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    volume5m: num(a.volume_usd?.m5),
    volume1h: num(a.volume_usd?.h1),
    volume6h: num(a.volume_usd?.h6),
    volume24h: num(a.volume_usd?.h24),
    priceChange5m: num(a.price_change_percentage?.m5),
    priceChange1h: num(a.price_change_percentage?.h1),
    priceChange6h: num(a.price_change_percentage?.h6),
    priceChange24h: num(a.price_change_percentage?.h24),
    buys5m: a.transactions?.m5?.buys,
    sells5m: a.transactions?.m5?.sells,
    buys1h: a.transactions?.h1?.buys,
    sells1h: a.transactions?.h1?.sells,
    pairCreatedAt: Number.isFinite(createdAt) ? createdAt : undefined,
    source: GECKOTERMINAL,
    url: `https://www.geckoterminal.com/${chainInfo(chain).geckoterminalId}/pools/${a.address}`,
    timestamp: Date.now(),
  };
}

/** Unique buyers/sellers per pool — GeckoTerminal-only signal. */
export function uniqueTraders(pool: Pool, window: 'm5' | 'h1' | 'h24'): number | undefined {
  const t = pool.attributes.transactions?.[window];
  if (!t) return undefined;
  const buyers = t.buyers ?? undefined;
  const sellers = t.sellers ?? undefined;
  if (buyers === undefined && sellers === undefined) return undefined;
  return (buyers ?? 0) + (sellers ?? 0);
}

async function poolList(
  path: string,
  chain: ChainId,
  cacheKey: string,
  ttl: number,
): Promise<{ markets: NormalizedMarket[]; pools: Pool[] }> {
  const res = await fetchJson({
    provider: GECKOTERMINAL,
    url: `${BASE}${path}`,
    headers: HEADERS,
    schema: poolListSchema,
    cacheKey,
    cacheTtlSeconds: ttl,
    timeoutMs: 15_000,
  });
  if (!res.ok) return { markets: [], pools: [] };
  const lookup = buildLookup(res.data.included);
  const markets = res.data.data
    .map((p) => toMarket(p, chain, lookup))
    .filter((m): m is NormalizedMarket => m !== undefined);
  return { markets, pools: res.data.data };
}

export async function gtNewPools(chain: ChainId): Promise<NormalizedMarket[]> {
  const net = chainInfo(chain).geckoterminalId;
  const { markets } = await poolList(
    `/networks/${net}/new_pools?include=base_token,dex`,
    chain,
    `gt:new:${net}`,
    45,
  );
  return markets;
}

export async function gtTrendingPools(
  chain: ChainId,
  duration: '5m' | '1h' | '6h' | '24h' = '1h',
): Promise<NormalizedMarket[]> {
  const net = chainInfo(chain).geckoterminalId;
  const { markets } = await poolList(
    `/networks/${net}/trending_pools?duration=${duration}&include=base_token,dex`,
    chain,
    `gt:trending:${net}:${duration}`,
    45,
  );
  return markets;
}

export async function gtTokenPools(chain: ChainId, address: string): Promise<NormalizedMarket[]> {
  const net = chainInfo(chain).geckoterminalId;
  const { markets } = await poolList(
    `/networks/${net}/tokens/${address}/pools?include=base_token,dex`,
    chain,
    `gt:tokenpools:${net}:${address.toLowerCase()}`,
    30,
  );
  return markets;
}

/** Cross-network pool search. `network` narrows it server-side. */
export async function gtSearchPools(query: string, chain: ChainId): Promise<NormalizedMarket[]> {
  const net = chainInfo(chain).geckoterminalId;
  const { markets } = await poolList(
    `/search/pools?query=${encodeURIComponent(query)}&network=${net}&include=base_token,dex`,
    chain,
    `gt:search:${net}:${query.toLowerCase()}`,
    60,
  );
  return markets;
}

export interface DexRow {
  id: string;
  label: string;
}

export async function gtDexes(chain: ChainId): Promise<DexRow[]> {
  const net = chainInfo(chain).geckoterminalId;
  const res = await fetchJson({
    provider: GECKOTERMINAL,
    url: `${BASE}/networks/${net}/dexes`,
    headers: HEADERS,
    schema: dexListSchema,
    cacheKey: `gt:dexes:${net}`,
    cacheTtlSeconds: 3600,
  });
  if (!res.ok) return [];
  return unique(
    res.data.data.map((d) => ({ id: d.id, label: d.attributes?.name ?? d.id })),
    (d) => d.id,
  );
}
