/**
 * DexScreener adapter.
 *
 * Documented, key-free endpoints (verified live before wiring):
 *   GET /latest/dex/search?q=            — text search across chains
 *   GET /latest/dex/tokens/{addresses}   — up to 30 comma-separated addresses
 *   GET /token-pairs/v1/{chain}/{addr}   — every pool for one token
 *   GET /token-profiles/latest/v1        — newly profiled tokens (discovery feed)
 *   GET /token-boosts/latest/v1          — recently boosted tokens
 *
 * Rate limits are per-IP and undocumented in exact numbers, so every call is
 * cached and the shared http client backs off on 429.
 */

import { z } from 'zod';
import { fetchJson } from '../../lib/http';
import { registerProvider } from '../../lib/health';
import { num, unique } from '../../lib/util';
import type { ChainId, NormalizedMarket, NormalizedToken } from '../../lib/types';
import { chainFromDexscreener, normalizeAddress } from '../../chains/registry';

export const DEXSCREENER = 'dexscreener';
const BASE = 'https://api.dexscreener.com';

export function registerDexscreener(): void {
  registerProvider({
    id: DEXSCREENER,
    label: 'DexScreener',
    kind: 'market-data',
    configured: true,
    note: 'Public API, no key required.',
    docs: 'https://docs.dexscreener.com/api/reference',
  });
}

const tokenSchema = z.object({
  address: z.string(),
  name: z.string().optional(),
  symbol: z.string().optional(),
});

const pairSchema = z.object({
  chainId: z.string(),
  dexId: z.string(),
  pairAddress: z.string(),
  url: z.string().optional(),
  baseToken: tokenSchema,
  quoteToken: tokenSchema.optional(),
  priceUsd: z.union([z.string(), z.number()]).optional(),
  liquidity: z.object({ usd: z.number().optional() }).partial().optional(),
  fdv: z.number().optional(),
  marketCap: z.number().optional(),
  volume: z
    .object({ m5: z.number(), h1: z.number(), h6: z.number(), h24: z.number() })
    .partial()
    .optional(),
  priceChange: z
    .object({ m5: z.number(), h1: z.number(), h6: z.number(), h24: z.number() })
    .partial()
    .optional(),
  txns: z
    .record(z.string(), z.object({ buys: z.number(), sells: z.number() }).partial())
    .optional(),
  pairCreatedAt: z.number().optional(),
  info: z
    .object({
      imageUrl: z.string().optional(),
      websites: z.array(z.object({ url: z.string() }).passthrough()).optional(),
      socials: z.array(z.object({ type: z.string(), url: z.string() }).passthrough()).optional(),
    })
    .partial()
    .optional(),
});

type Pair = z.infer<typeof pairSchema>;

const searchSchema = z.object({ pairs: z.array(pairSchema).nullable().optional() });
const pairListSchema = z.array(pairSchema);

const profileSchema = z.array(
  z
    .object({
      chainId: z.string(),
      tokenAddress: z.string(),
      description: z.string().optional(),
      icon: z.string().optional(),
      links: z.array(z.object({ type: z.string().optional(), url: z.string() }).passthrough()).optional(),
    })
    .passthrough(),
);

function toToken(pair: Pair, chain: ChainId): NormalizedToken {
  return {
    chain,
    address: normalizeAddress(chain, pair.baseToken.address),
    symbol: (pair.baseToken.symbol ?? '').trim(),
    name: (pair.baseToken.name ?? '').trim(),
    imageUrl: pair.info?.imageUrl,
    websites: pair.info?.websites?.map((w) => w.url),
    socials: pair.info?.socials?.map((s) => ({ type: s.type, url: s.url })),
    createdAt: pair.pairCreatedAt,
  };
}

function toMarket(pair: Pair): NormalizedMarket | undefined {
  const chain = chainFromDexscreener(pair.chainId);
  if (!chain) return undefined;
  return {
    chain,
    dex: pair.dexId,
    pairAddress: pair.pairAddress,
    baseToken: toToken(pair, chain),
    quoteSymbol: pair.quoteToken?.symbol ?? '',
    priceUsd: num(pair.priceUsd),
    liquidityUsd: pair.liquidity?.usd,
    fdvUsd: pair.fdv,
    marketCapUsd: pair.marketCap,
    volume5m: pair.volume?.m5,
    volume1h: pair.volume?.h1,
    volume6h: pair.volume?.h6,
    volume24h: pair.volume?.h24,
    priceChange5m: pair.priceChange?.m5,
    priceChange1h: pair.priceChange?.h1,
    priceChange6h: pair.priceChange?.h6,
    priceChange24h: pair.priceChange?.h24,
    buys5m: pair.txns?.m5?.buys,
    sells5m: pair.txns?.m5?.sells,
    buys1h: pair.txns?.h1?.buys,
    sells1h: pair.txns?.h1?.sells,
    pairCreatedAt: pair.pairCreatedAt,
    source: DEXSCREENER,
    url: pair.url,
    timestamp: Date.now(),
  };
}

/** Free-text search. Returns markets on enabled chains only. */
export async function dsSearch(query: string): Promise<NormalizedMarket[]> {
  const res = await fetchJson({
    provider: DEXSCREENER,
    url: `${BASE}/latest/dex/search?q=${encodeURIComponent(query)}`,
    schema: searchSchema,
    cacheKey: `ds:search:${query.toLowerCase()}`,
    cacheTtlSeconds: 45,
    timeoutMs: 12_000,
  });
  if (!res.ok) return [];
  return (res.data.pairs ?? []).map(toMarket).filter((m): m is NormalizedMarket => m !== undefined);
}

/** Every pool for one token, across every DEX DexScreener indexes. */
export async function dsTokenPairs(chain: ChainId, address: string): Promise<NormalizedMarket[]> {
  const res = await fetchJson({
    provider: DEXSCREENER,
    url: `${BASE}/token-pairs/v1/${chain}/${address}`,
    schema: pairListSchema,
    cacheKey: `ds:tokenpairs:${chain}:${address.toLowerCase()}`,
    cacheTtlSeconds: 20,
  });
  if (!res.ok) return [];
  return res.data.map(toMarket).filter((m): m is NormalizedMarket => m !== undefined);
}

/** Batched token lookup — up to 30 addresses per request, one chain at a time. */
export async function dsTokens(chain: ChainId, addresses: string[]): Promise<NormalizedMarket[]> {
  const wanted = unique(addresses, (a) => a.toLowerCase()).slice(0, 30);
  if (wanted.length === 0) return [];
  const res = await fetchJson({
    provider: DEXSCREENER,
    url: `${BASE}/latest/dex/tokens/${wanted.join(',')}`,
    schema: searchSchema,
    cacheKey: `ds:tokens:${chain}:${wanted.join(',').toLowerCase()}`,
    cacheTtlSeconds: 20,
  });
  if (!res.ok) return [];
  return (res.data.pairs ?? [])
    .map(toMarket)
    .filter((m): m is NormalizedMarket => m !== undefined && m.chain === chain);
}

export interface DsProfile {
  chain: ChainId;
  address: string;
  description?: string;
  icon?: string;
  links: string[];
}

/**
 * Newly profiled and newly boosted tokens. This is a *discovery* feed: tokens
 * that someone just bothered to attach metadata to, which is where freshly
 * launched meme tokens show up first.
 */
export async function dsNewProfiles(): Promise<DsProfile[]> {
  const paths = ['/token-profiles/latest/v1', '/token-boosts/latest/v1'];
  const out: DsProfile[] = [];
  for (const path of paths) {
    const res = await fetchJson({
      provider: DEXSCREENER,
      url: `${BASE}${path}`,
      schema: profileSchema,
      cacheKey: `ds:profiles:${path}`,
      cacheTtlSeconds: 60,
    });
    if (!res.ok) continue;
    for (const row of res.data) {
      const chain = chainFromDexscreener(row.chainId);
      if (!chain) continue;
      out.push({
        chain,
        address: normalizeAddress(chain, row.tokenAddress),
        description: row.description,
        icon: row.icon,
        links: (row.links ?? []).map((l) => l.url),
      });
    }
  }
  return unique(out, (p) => `${p.chain}:${p.address}`);
}
