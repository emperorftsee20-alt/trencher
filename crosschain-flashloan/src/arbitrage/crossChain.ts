// Cross-chain opportunity detection: same math as same-chain, but the two
// legs live on different chains and the asset crosses via Relay. Cost model:
//   flash loan (origin side, optional) + relay all-in fee + gas on both sides
//   + slippage on both legs.
// Relay fees come from LIVE relayQuote at detection time — never cached,
// never estimated.

import type {PriceQuote} from "../chains/types.js";
import type {Opportunity} from "./detect.js";
import {calculateProfit, type CostBreakdown} from "./profit.js";
import {env} from "../config/env.js";
import {quoteRelayImpactBps, NATIVE_SENTINEL, type RelayImpact} from "../relay/client.js";

/** Gas for: origin buy swap + destination sell swap. */
const ORIGIN_GAS_UNITS = 250_000n;
const DESTINATION_GAS_UNITS = 250_000n;

export interface CrossChainInputs {
  /** Best stable->native quote on the origin chain. */
  buy: PriceQuote;
  /** Best native->stable quote on the destination chain. */
  sell: PriceQuote;
  gasPriceWeiOrigin: bigint;
  gasPriceWeiDestination: bigint;
  /**
   * Native gas conversion on each side, as exact integer rates derived from
   * live WETH->stable quotes: stable base units per native wei (num/den).
   * No floating point — token amounts and costs stay in bigint end to end.
   */
  nativePriceOrigin: StableRate | undefined;
  nativePriceDestination: StableRate | undefined;
  relay: RelayImpact;
}

/** A price as an exact fraction of base units (stable per native wei). */
export interface StableRate {
  num: bigint;
  den: bigint;
}

/**
 * Evaluate one cross-chain route. Pure given live inputs; the caller supplies
 * the relay quote so tests can pin the math.
 */
export function evaluateCrossChain(inputs: CrossChainInputs): Opportunity {
  const {buy, sell} = inputs;
  const slippageBps = BigInt(env().maxSlippageBps);

  // Units: everything in stable base units of the ORIGIN chain's stable.
  // proceeds = (native bought) * (stable per native on destination), scaled.
  const nativeBought = buy.amountOut;
  const stablePerNativeDest = sell.amountOut === 0n || sell.amountIn === 0n
    ? 0n
    : (sell.amountOut * 10n ** 18n) / sell.amountIn; // 1e18 fixed point
  const proceeds = (nativeBought * stablePerNativeDest) / 10n ** 18n;

  // Gas costs in native wei -> stable units via live integer rates.
  const gasOriginStable = nativeWeiToStable(
    ORIGIN_GAS_UNITS * inputs.gasPriceWeiOrigin,
    inputs.nativePriceOrigin,
  );
  const gasDestStable = nativeWeiToStable(
    DESTINATION_GAS_UNITS * inputs.gasPriceWeiDestination,
    inputs.nativePriceDestination,
  );

  const costs: CostBreakdown = {
    grossProfit: 0n,
    flashLoanFeeBps: 0n, // origin-side flash loan; filled by execution planner
    dexFeeBps: 0n,
    relayFeeBps: inputs.relay.impactBps,
    gasCostBase: gasOriginStable + gasDestStable,
    slippageBps,
  };
  const profit = calculateProfit(buy.amountIn, proceeds, costs);

  return {
    shape: "cross-chain",
    originChain: buy.chain,
    destinationChain: sell.chain,
    intermediate: buy.tokenOut,
    stable: buy.tokenIn,
    buy,
    sell,
    amountIn: buy.amountIn,
    profit,
    needsRecheck: true,
  };
}

function nativeWeiToStable(wei: bigint, rate: StableRate | undefined): bigint {
  if (!rate || rate.den === 0n || rate.num === 0n) return 0n;
  // stable base = wei * (stable base per wei) — exact integer math.
  return (wei * rate.num) / rate.den;
}

/** Live relay impact for a route, in bps. Throws up to the caller. */
export async function liveRelayImpact(
  originChainId: number,
  destinationChainId: number,
  amountIn: string,
  tokenAddress: `0x${string}`,
): Promise<RelayImpact> {
  return quoteRelayImpactBps({originChainId, destinationChainId, amountIn, tokenAddress});
}

// ---------------------------------------------------------------------------
// Cross-chain pairing + execution classification.
//
// The spec's four classes, decided from live facts only:
//   ATOMIC            — the two legs are on one chain (handled by detectSameChain)
//   CROSS_CHAIN_FAST  — Relay quotes an executable route for the asset
//   BRIDGE_REQUIRED   — no Relay route, but the asset exists at the same
//                       address on both chains (canonical bridge exists, slow)
//   NOT_EXECUTABLE    — no Relay route and no shared deployment: no known path
// Only CROSS_CHAIN_FAST routes get executable-profit math; the others are
// reported so the operator sees the spread AND why it cannot be captured.

import {detectIsStable} from "./detect.js";
import type {ConnectedChain} from "../chains/types.js";

export type ExecutionClass = "ATOMIC" | "CROSS_CHAIN_FAST" | "BRIDGE_REQUIRED" | "NOT_EXECUTABLE";

export interface CrossChainOpportunity {
  asset: string;
  originChain: string;
  destinationChain: string;
  buy: PriceQuote;
  sell: PriceQuote;
  /** Classification before profit math; NOT_EXECUTABLE rows carry no profit. */
  executionClass: ExecutionClass;
  /** Set for CROSS_CHAIN_FAST — full net-profit math incl. live relay fee. */
  opportunity?: Opportunity;
  /** Why a non-executable spread exists (Relay error text, etc.). */
  note?: string;
}

/** Token address by (chainId, symbol) from the chain registry. */
function tokenAddressOn(chains: ConnectedChain[], chainId: number, symbol: string): `0x${string}` | undefined {
  const chain = chains.find((c) => c.def.chainId === chainId);
  if (!chain) return undefined;
  const all = [chain.def.tokens.WETH, chain.def.tokens.USDC, chain.def.tokens.USDT, chain.def.tokens.DAI, ...chain.def.volatileTokens];
  return all.find((t) => t?.symbol === symbol)?.address;
}

/** Best quote per (chain, tokenIn->tokenOut); ties keep the higher amountOut. */
function bestPerPair(quotes: PriceQuote[]): PriceQuote[] {
  const best = new Map<string, PriceQuote>();
  for (const q of quotes) {
    const key = `${q.chainId}:${q.tokenIn}->${q.tokenOut}`;
    const cur = best.get(key);
    if (!cur || q.amountOut > cur.amountOut) best.set(key, q);
  }
  return [...best.values()];
}

/** Live WETH->stable rate for gas conversion (per chain), as num/den. */
function nativePriceStable(quotes: PriceQuote[], chainId: number): StableRate | undefined {
  const weth = bestPerPair(
    quotes.filter((x) => x.chainId === chainId && x.tokenIn === "WETH" && detectIsStable(x.tokenOut)),
  )[0];
  if (!weth || weth.amountIn === 0n) return undefined;
  return {num: weth.amountOut, den: weth.amountIn};
}

/**
 * Detect cross-chain opportunities in one snapshot: pair every chain's best
 * stable->asset buy with every other chain's best asset->stable sell, probe
 * Relay for a live route, classify, and (when fast) run full profit math.
 */
export async function detectCrossChain(
  quotes: PriceQuote[],
  chains: ConnectedChain[],
  gasPriceWeiByChain: Map<number, bigint>,
): Promise<CrossChainOpportunity[]> {
  const best = bestPerPair(quotes);
  const buys = best.filter((q) => detectIsStable(q.tokenIn) && !detectIsStable(q.tokenOut));
  const sells = best.filter((q) => !detectIsStable(q.tokenIn) && detectIsStable(q.tokenOut));

  const out: CrossChainOpportunity[] = [];
  for (const buy of buys) {
    for (const sell of sells) {
      if (buy.chainId === sell.chainId) continue; // same-chain handled elsewhere
      if (buy.tokenOut !== sell.tokenIn) continue; // different asset symbols never pair
      const asset = buy.tokenOut;

      const originAddr = tokenAddressOn(chains, buy.chainId, asset);
      const destAddr = tokenAddressOn(chains, sell.chainId, asset);
      if (!originAddr || !destAddr) continue;

      // Live Relay probe: does a fast route exist for this asset right now?
      // Wrapped-native assets bridge as native: Relay's currency universe is
      // native ETH + canonical tokens, not WETH.
      let relay: RelayImpact | undefined;
      let relayError: string | undefined;
      try {
        relay = await quoteRelayImpactBps({
          originChainId: buy.chainId,
          destinationChainId: sell.chainId,
          amountIn: buy.amountOut.toString(),
          tokenAddress: asset === "WETH" ? NATIVE_SENTINEL : originAddr,
        });
      } catch (e) {
        relayError = String(e).slice(0, 120);
      }

      let executionClass: ExecutionClass;
      if (relay) {
        executionClass = "CROSS_CHAIN_FAST";
      } else if (originAddr.toLowerCase() === destAddr.toLowerCase()) {
        executionClass = "BRIDGE_REQUIRED"; // same-address deployment => canonical bridge exists
      } else {
        executionClass = "NOT_EXECUTABLE";
      }

      const row: CrossChainOpportunity = {
        asset,
        originChain: buy.chain,
        destinationChain: sell.chain,
        buy,
        sell,
        executionClass,
        note: relayError,
      };

      if (relay) {
        row.opportunity = evaluateCrossChain({
          buy,
          sell,
          gasPriceWeiOrigin: gasPriceWeiByChain.get(buy.chainId) ?? 0n,
          gasPriceWeiDestination: gasPriceWeiByChain.get(sell.chainId) ?? 0n,
          nativePriceOrigin: nativePriceStable(quotes, buy.chainId),
          nativePriceDestination: nativePriceStable(quotes, sell.chainId),
          relay,
        });
      }
      out.push(row);
    }
  }
  return out;
}
