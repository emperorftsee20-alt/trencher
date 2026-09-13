// Continuous multi-chain DEX price scanner.
//
// One pass = for every connected chain, quote every registered trade pair
// across all venues and publish a ScanResult snapshot. Token discovery is
// registry-driven, NOT hardcoded to WETH/USDC: each chain contributes
//   - the core pair: wrapped native <-> its stable,
//   - every volatile asset (LSK, WBTC, ...) <-> the chain's stable,
//   - every volatile asset <-> wrapped native,
// so the same asset is price-compared across chains. Where an asset has no
// direct stable pool (LSK on Base lives only in WETH pools), the scanner
// synthesizes a two-hop quote (asset -> WETH -> stable, both legs live) and
// labels the venue "synth(...)" — slippage on both legs is included because
// both legs are real quotes.
// The opportunity detector consumes snapshots; nothing here sends transactions.

import type {ConnectedChain, PriceQuote, Token} from "../chains/types.js";
import {quoteAllVenues} from "../dex/quotes.js";
import {env} from "../config/env.js";

export interface ScanResult {
  startedAtMs: number;
  tookMs: number;
  quotes: PriceQuote[];
  errors: {chain: string; error: string}[];
}

export type ScanPass = (result: ScanResult) => void | Promise<void>;

export interface ScannerOptions {
  /** Called after every completed pass. */
  onPass?: ScanPass;
}

/** Default probe for the native leg: 1 wrapped unit. */
const NATIVE_PROBE = 10n ** 18n;
/** WETH -> volatile probe: 0.1 wrapped unit (thin pools must not be swept). */
const NATIVE_TO_VOLATILE_PROBE = 10n ** 17n;
/** Stable leg probe: 1000 units of the chain's stable. */
const STABLE_PROBE_UNITS = 1000n;

/** The stable this chain prices volatile assets against (per-chain reality). */
function stableOf(chain: ConnectedChain): Token | undefined {
  const pref = chain.def.stablePreference ?? ["USDC", "USDT"];
  for (const key of pref) {
    const t = chain.def.tokens[key];
    if (t) return t;
  }
  return undefined;
}

interface PairSpec {
  tokenIn: Token;
  tokenOut: Token;
  amountIn: bigint;
}

/** Every (token, direction, probe size) this chain contributes to a pass. */
export function pairsFor(chain: ConnectedChain): PairSpec[] {
  const native = chain.def.tokens.WETH;
  const stable = stableOf(chain);
  const pairs: PairSpec[] = [];
  if (native && stable) {
    pairs.push({tokenIn: native, tokenOut: stable, amountIn: NATIVE_PROBE});
    pairs.push({tokenIn: stable, tokenOut: native, amountIn: STABLE_PROBE_UNITS * 10n ** BigInt(stable.decimals)});
  }
  for (const v of chain.def.volatileTokens) {
    if (stable) {
      pairs.push({tokenIn: stable, tokenOut: v, amountIn: STABLE_PROBE_UNITS * 10n ** BigInt(stable.decimals)});
      pairs.push({tokenIn: v, tokenOut: stable, amountIn: v.probeAmount});
    }
    if (native) {
      pairs.push({tokenIn: v, tokenOut: native, amountIn: v.probeAmount});
      pairs.push({tokenIn: native, tokenOut: v, amountIn: NATIVE_TO_VOLATILE_PROBE});
    }
  }
  return pairs;
}

/**
 * Synthesize asset<->stable quotes through WETH for assets whose direct
 * stable pool does not exist on this chain. Both legs are live quotes from
 * this pass (leg amounts are chained: leg-1 output feeds leg-2 input), so
 * both legs' slippage and fees are already inside the numbers.
 */
export async function synthesizeViaNative(
  chain: ConnectedChain,
  quotes: PriceQuote[],
): Promise<PriceQuote[]> {
  const native = chain.def.tokens.WETH;
  const stable = stableOf(chain);
  if (!native || !stable) return [];
  const out: PriceQuote[] = [];

  for (const v of chain.def.volatileTokens) {
    const directStable = quotes.some(
      (q) =>
        q.chainId === chain.def.chainId &&
        ((q.tokenIn === v.symbol && q.tokenOut === stable.symbol) ||
          (q.tokenIn === stable.symbol && q.tokenOut === v.symbol)),
    );
    if (directStable) continue; // real pool exists — no synthetic needed

    const bestOf = (from: string, to: string): PriceQuote | undefined =>
      quotes
        .filter((q) => q.chainId === chain.def.chainId && q.tokenIn === from && q.tokenOut === to && q.amountOut > 0n)
        .sort((a, b) => (a.amountOut < b.amountOut ? 1 : -1))[0];

    // stable -> asset: stable -> WETH -> asset. The second leg supplies the
    // RATE (asset per WETH); apply it to leg-1's WETH output.
    const s2n = bestOf(stable.symbol, native.symbol);
    const n2v = bestOf(native.symbol, v.symbol);
    if (s2n && n2v && n2v.amountIn > 0n) {
      const mid = (s2n.amountOut * n2v.amountOut) / n2v.amountIn;
      if (mid > 0n) {
        out.push({
          chain: s2n.chain,
          chainId: s2n.chainId,
          venueKey: `synth(${s2n.venueKey}+${n2v.venueKey})`,
          tokenIn: stable.symbol,
          tokenOut: v.symbol,
          amountIn: s2n.amountIn,
          amountOut: mid,
          decimalsIn: stable.decimals,
          decimalsOut: v.decimals,
          blockNumber: s2n.blockNumber,
          timestampMs: s2n.timestampMs,
        });
      }
    }

    // asset -> stable: asset -> WETH -> stable. Second leg supplies the rate
    // (stable per WETH), applied to leg-1's WETH output.
    const v2n = bestOf(v.symbol, native.symbol);
    const n2s = bestOf(native.symbol, stable.symbol);
    if (v2n && n2s && n2s.amountIn > 0n) {
      const mid = (v2n.amountOut * n2s.amountOut) / n2s.amountIn;
      if (mid > 0n) {
        out.push({
          chain: v2n.chain,
          chainId: v2n.chainId,
          venueKey: `synth(${v2n.venueKey}+${n2s.venueKey})`,
          tokenIn: v.symbol,
          tokenOut: stable.symbol,
          amountIn: v2n.amountIn,
          amountOut: mid,
          decimalsIn: v.decimals,
          decimalsOut: stable.decimals,
          blockNumber: v2n.blockNumber,
          timestampMs: v2n.timestampMs,
        });
      }
    }
  }
  return out;
}

async function scanChain(
  chain: ConnectedChain,
): Promise<{quotes: PriceQuote[]; error?: string}> {
  try {
    const settled = await Promise.allSettled(
      pairsFor(chain).map((p) => quoteAllVenues(chain.client, chain.def, p.tokenIn, p.tokenOut, p.amountIn)),
    );
    const quotes: PriceQuote[] = [];
    for (const s of settled) {
      if (s.status === "fulfilled") quotes.push(...s.value);
    }
    quotes.push(...(await synthesizeViaNative(chain, quotes)));
    return {quotes};
  } catch (e) {
    return {quotes: [], error: String(e).slice(0, 200)};
  }
}

/** Run one full scan pass across all connected chains. Never throws. */
export async function scanOnce(
  chains: ConnectedChain[],
  options: ScannerOptions = {},
): Promise<ScanResult> {
  void options;
  const startedAtMs = Date.now();
  const quotes: PriceQuote[] = [];
  const errors: {chain: string; error: string}[] = [];

  const settled = await Promise.allSettled(chains.map((c) => scanChain(c)));
  settled.forEach((s, i) => {
    const chain = chains[i]!;
    if (s.status === "fulfilled") {
      quotes.push(...s.value.quotes);
      if (s.value.error) errors.push({chain: chain.def.name, error: s.value.error});
    } else {
      errors.push({chain: chain.def.name, error: String(s.reason).slice(0, 200)});
    }
  });
  return {startedAtMs, tookMs: Date.now() - startedAtMs, quotes, errors};
}

/** Continuous scanning loop; resolves never (caller runs it forever). */
export async function startScanner(
  chains: ConnectedChain[],
  options: ScannerOptions = {},
): Promise<void> {
  const interval = env().scanIntervalMs;
  for (;;) {
    const result = await scanOnce(chains);
    if (options.onPass) await options.onPass(result);
    await new Promise((r) => setTimeout(r, interval));
  }
}
