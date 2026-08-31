/**
 * Entity resolution: does this token represent that trend?
 *
 * This is the step that decides whether a meme has been tokenized, so it has to
 * be conservative. Everything here is pure and unit-tested; the network part is
 * `findTrendTokens` at the bottom, which only fetches and then calls in.
 *
 * Confidence is a claim about *identity*, never about quality: a 0.95 match on a
 * rug is still a 0.95 match. Liquidity and risk are scored elsewhere.
 */

import type { ChainId, NormalizedMarket, NormalizedToken, TokenMatch, TrendCandidate } from '../lib/types';
import { alphanum, similarity, tokenizeWords, unique } from '../lib/util';
import { enabledChains } from '../chains/registry';
import { mapLimit } from '../lib/http';
import { dsSearch, dsTokenPairs } from './aggregators/dexscreener';
import { gtSearchPools, gtTokenPools } from './aggregators/geckoterminal';
import { aggregateMarkets, dedupeMarkets, groupByToken } from './merge';

/** Below this a candidate token is not reported as the trend's token at all. */
export const MIN_CONFIDENCE = 0.5;

/** Terms too short to identify anything — "ai", "gm", "up". */
const MIN_TERM_CHARS = 3;

export interface MatchScore {
  confidence: number;
  reasons: string[];
}

function linkText(token: NormalizedToken): string {
  return [...(token.websites ?? []), ...(token.socials ?? []).map((s) => s.url)]
    .join(' ')
    .toLowerCase();
}

/**
 * Score one token against the trend's search terms. Returns the strongest
 * single reason found, plus every reason for display.
 */
export function matchConfidence(terms: string[], token: NormalizedToken): MatchScore {
  const symbolAl = alphanum(token.symbol);
  const nameAl = alphanum(token.name);
  const nameWords = new Set(tokenizeWords(token.name));
  const links = linkText(token);

  let best = 0;
  const reasons: string[] = [];
  const note = (score: number, reason: string) => {
    if (score > best) best = score;
    reasons.push(reason);
  };

  for (const term of terms) {
    const termAl = alphanum(term);
    if (termAl.length < MIN_TERM_CHARS) continue;

    if (symbolAl !== '' && symbolAl === termAl) {
      note(0.95, `ticker $${token.symbol} is exactly "${term}"`);
      continue;
    }
    if (nameAl !== '' && nameAl === termAl) {
      note(0.9, `name "${token.name}" is exactly "${term}"`);
      continue;
    }
    if (symbolAl.length >= MIN_TERM_CHARS && similarity(symbolAl, termAl) >= 0.85) {
      note(0.72, `ticker $${token.symbol} is a near match for "${term}"`);
    }
    if (termAl.length >= 4 && nameAl.includes(termAl)) {
      note(0.68, `name "${token.name}" contains "${term}"`);
    }
    if (termAl.length >= 4 && symbolAl.includes(termAl)) {
      note(0.6, `ticker $${token.symbol} contains "${term}"`);
    }
    const termWords = tokenizeWords(term);
    if (termWords.length >= 2 && termWords.every((w) => nameWords.has(w))) {
      note(0.62, `name covers every word of "${term}"`);
    }
    if (nameAl.length >= 4 && similarity(nameAl, termAl) >= 0.8) {
      note(0.55, `name "${token.name}" is a near match for "${term}"`);
    }
    if (termAl.length >= 4 && links.includes(termAl)) {
      note(Math.min(0.99, best + 0.05), `token links reference "${term}"`);
    }
  }

  return { confidence: Math.min(0.99, best), reasons: unique(reasons, (r) => r).slice(0, 5) };
}

/** Build a `TokenMatch` from every pool observed for one token. */
export function buildTokenMatch(
  terms: string[],
  markets: NormalizedMarket[],
): TokenMatch | undefined {
  const deduped = dedupeMarkets(markets);
  const first = deduped[0];
  if (!first) return undefined;

  // Take the richest token metadata across the pools — thin pools often carry
  // an empty symbol.
  const token = deduped.reduce<NormalizedToken>((best, m) => {
    const score = (t: NormalizedToken) => (t.symbol ? 2 : 0) + (t.name ? 1 : 0) + (t.imageUrl ? 1 : 0);
    return score(m.baseToken) > score(best) ? m.baseToken : best;
  }, first.baseToken);

  const { confidence, reasons } = matchConfidence(terms, token);
  if (confidence < MIN_CONFIDENCE) return undefined;

  const agg = aggregateMarkets(deduped);
  return {
    token,
    markets: deduped.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)),
    confidence,
    reasons,
    totalLiquidityUsd: agg.totalLiquidityUsd,
    totalVolume1h: agg.totalVolume1h,
    totalVolume24h: agg.totalVolume24h,
    buys1h: agg.buys1h,
    sells1h: agg.sells1h,
    ageMs: agg.firstPairCreatedAt === undefined ? undefined : Date.now() - agg.firstPairCreatedAt,
    dexCount: agg.dexCount,
  };
}

/** Search terms worth spending a provider call on. */
export function searchTerms(candidate: Pick<TrendCandidate, 'phrase' | 'aliases'>): string[] {
  return unique(
    [candidate.phrase, ...candidate.aliases]
      .map((t) => t.trim())
      .filter((t) => alphanum(t).length >= MIN_TERM_CHARS),
    (t) => t.toLowerCase(),
  ).slice(0, 5);
}

export interface FindOptions {
  /** Cap on how many search terms actually hit the network. */
  maxTerms?: number;
  /** Restrict to these chains; defaults to every enabled chain. */
  chains?: ChainId[];
}

/**
 * Search both aggregators for tokens matching a trend, then deepen the search on
 * the survivors: the search endpoints only return a couple of pools per token,
 * so once a token is identified we pull its full pool list for accurate
 * liquidity, DEX count and arbitrage spreads.
 */
export async function findTrendTokens(
  candidate: Pick<TrendCandidate, 'phrase' | 'aliases'>,
  opts: FindOptions = {},
): Promise<TokenMatch[]> {
  const terms = searchTerms(candidate).slice(0, opts.maxTerms ?? 3);
  if (terms.length === 0) return [];
  const chains = opts.chains ?? enabledChains().map((c) => c.id);
  const chainSet = new Set(chains);

  const searched = await mapLimit(terms, 2, async (term) => {
    const [ds, ...gt] = await Promise.all([
      dsSearch(term),
      ...chains.map((chain) => gtSearchPools(term, chain)),
    ]);
    return [...ds, ...gt.flat()];
  });

  const found = searched.flat().filter((m) => chainSet.has(m.chain));
  const grouped = groupByToken(dedupeMarkets(found));

  // Identify first from the shallow search results, then fetch full pool lists
  // only for the tokens that actually matched.
  const shallow: TokenMatch[] = [];
  for (const markets of grouped.values()) {
    const match = buildTokenMatch(terms, markets);
    if (match) shallow.push(match);
  }
  shallow.sort((a, b) => b.confidence - a.confidence || b.totalLiquidityUsd - a.totalLiquidityUsd);
  const top = shallow.slice(0, 6);

  const deepened = await mapLimit(top, 3, async (match) => {
    const { chain, address } = match.token;
    const [ds, gt] = await Promise.all([
      dsTokenPairs(chain, address),
      gtTokenPools(chain, address),
    ]);
    const all = [...match.markets, ...ds, ...gt].filter((m) => m.baseToken.address === address);
    return buildTokenMatch(terms, all) ?? match;
  });

  return deepened.sort(
    (a, b) => b.confidence - a.confidence || b.totalLiquidityUsd - a.totalLiquidityUsd,
  );
}
