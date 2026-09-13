// Opportunity detector.
//
// Two route shapes, two detection paths:
//
//  1. Same-chain cross-venue: buy on venue A, sell on venue B, one chain,
//     atomic — flash-loan borrow -> swap -> swap -> repay in one transaction.
//  2. Cross-chain: buy on chain A, relay the asset, sell on chain B. NOT
//     atomic: capital is at risk during the relay window. The detector marks
//     these clearly so execution can require explicit confirmation.
//
// Detection itself is pure math over the latest scan snapshot; live costs
// (relay fee, gas) are fetched by the caller and passed in.

import type {PriceQuote} from "../chains/types.js";
import type {ProfitResult} from "./profit.js";
import {calculateProfit, type CostBreakdown} from "./profit.js";
import {env} from "../config/env.js";

export type RouteShape = "same-chain" | "cross-chain";

export interface Opportunity {
  shape: RouteShape;
  /** Chain of the buy leg. */
  originChain: string;
  /** Chain of the sell leg (=== originChain for same-chain routes). */
  destinationChain: string;
  /** Bridged/intermediate token, e.g. WETH. */
  intermediate: string;
  /** Stable token both legs price against, e.g. USDC. */
  stable: string;
  buy: PriceQuote;
  sell: PriceQuote;
  amountIn: bigint;
  profit: ProfitResult;
  /** True when the route needs a live re-check before execution. */
  needsRecheck: boolean;
}

/** Gas units for a 2-swap execution (flash loan + 2 swaps + repay). */
const EXECUTION_GAS_UNITS = 450_000n;
const RELAY_GAS_UNITS = 250_000n;

function gasCostBaseWei(gasUnits: bigint, gasPriceWei: bigint, nativePriceStablePerWei: bigint | undefined): bigint {
  // Convert native gas cost into stable/base units when a price is known;
  // without one, return the raw wei cost and let the caller decide.
  void nativePriceStablePerWei;
  return gasUnits * gasPriceWei;
}

/**
 * Detect same-chain cross-venue opportunities in a snapshot.
 *
 * A same-chain route pairs the cheapest "stable -> native" quote with the
 * best "native -> stable" quote on a DIFFERENT venue of the same chain, and
 * asks whether the round trip nets positive after costs.
 */
export function detectSameChain(
  quotes: PriceQuote[],
  gasPriceWeiByChain: Map<number, bigint>,
): Opportunity[] {
  const out: Opportunity[] = [];
  const slippageBps = BigInt(env().maxSlippageBps);

  // group buy (stable->native) and sell (native->stable) by chain
  const byChain = new Map<number, {buys: PriceQuote[]; sells: PriceQuote[]}>();
  for (const q of quotes) {
    const g = byChain.get(q.chainId) ?? {buys: [], sells: []};
    if (q.tokenIn !== q.tokenOut) {
      // buy leg: stable -> native; sell leg: native -> stable
      if (detectIsStable(q.tokenIn) && !detectIsStable(q.tokenOut)) g.buys.push(q);
      if (!detectIsStable(q.tokenIn) && detectIsStable(q.tokenOut)) g.sells.push(q);
    }
    byChain.set(q.chainId, g);
  }

  for (const [chainId, {buys, sells}] of byChain) {
    for (const buy of buys) {
      for (const sell of sells) {
        if (sell.venueKey === buy.venueKey) continue; // same venue: not arb
        // Same-venue round trip is quoted with the SAME probe notional on both
        // legs only when sizes match; detector requires matching units.
        if (buy.tokenOut !== sell.tokenIn || buy.tokenIn !== sell.tokenOut) continue;

        const costs: CostBreakdown = {
          grossProfit: 0n,
          flashLoanFeeBps: 0n, // filled by caller-aware layer (0 bps Morpho default)
          dexFeeBps: 0n,
          relayFeeBps: 0n,
          gasCostBase: gasCostBaseWei(
            EXECUTION_GAS_UNITS,
            gasPriceWeiByChain.get(chainId) ?? 0n,
            undefined,
          ),
          slippageBps,
        };
        // The scanner probes with fixed notional; a real route sizes up from
        // there. Profit math runs on the probe as the unit of account.
        const notional = buy.amountIn;
        const proceeds = sell.amountOut * buy.amountOut / (buy.amountIn === 0n ? 1n : buy.amountIn);
        const profit = calculateProfit(notional, proceeds, costs);
        if (profit.netProfit > 0n) {
          out.push({
            shape: "same-chain",
            originChain: buy.chain,
            destinationChain: sell.chain,
            intermediate: buy.tokenOut,
            stable: buy.tokenIn,
            buy,
            sell,
            amountIn: notional,
            profit,
            needsRecheck: true,
          });
        }
      }
    }
  }
  return out;
}

/** Stable-token heuristic; shared with the cross-chain detector. */
export function detectIsStable(symbol: string): boolean {
  return (
    symbol === "USDC" ||
    symbol === "USDT" ||
    symbol === "DAI" ||
    symbol === "USDG" ||
    symbol === "USDC.e" || // bridged USDC (Lisk)
    symbol === "USD₮0" // native USDT0 (Lisk)
  );
}

export type {CostBreakdown};
