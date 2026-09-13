// Tests for the cross-chain evaluator: relay impact and two-sided gas must
// both land in the net number.
import {describe, expect, it, beforeEach, afterEach} from "vitest";
import {evaluateCrossChain} from "./crossChain.js";
import type {PriceQuote} from "../chains/types.js";

function quote(over: Partial<PriceQuote>): PriceQuote {
  return {
    chain: "base",
    chainId: 8453,
    venueKey: "venue",
    tokenIn: "USDC",
    tokenOut: "WETH",
    amountIn: 1n,
    amountOut: 1n,
    decimalsIn: 18,
    decimalsOut: 6,
    blockNumber: 1n,
    timestampMs: 0,
    ...over,
  };
}

const originalEnv = process.env.MAX_SLIPPAGE_BPS;

describe("evaluateCrossChain", () => {
  beforeEach(() => {
    process.env.MAX_SLIPPAGE_BPS = "50";
  });
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.MAX_SLIPPAGE_BPS;
    else process.env.MAX_SLIPPAGE_BPS = originalEnv;
  });

  it("nets the relay impact against the spread", () => {
    // buy 0.5 WETH for 1000 USDC on Base; sell 0.5 WETH for 1030 USDC on Arbitrum.
    // gross +3%; relay 20 bps; gas zero (prices zeroed); slippage 50 bps => net positive.
    const opp = evaluateCrossChain({
      buy: quote({chain: "base", chainId: 8453, venueKey: "uni", tokenIn: "USDC", tokenOut: "WETH", amountIn: 1_000_000n, amountOut: 500n}),
      sell: quote({chain: "arbitrum", chainId: 42161, venueKey: "uni", tokenIn: "WETH", tokenOut: "USDC", amountIn: 500n, amountOut: 1_030_000n}),
      gasPriceWeiOrigin: 0n,
      gasPriceWeiDestination: 0n,
      nativePriceOrigin: undefined,
      nativePriceDestination: undefined,
      relay: {impactBps: 20n, etaSeconds: 30},
    });
    expect(opp.shape).toBe("cross-chain");
    expect(opp.originChain).toBe("base");
    expect(opp.destinationChain).toBe("arbitrum");
    // gross 30000; relay 2000; slip 5000 => net 23000 base units
    expect(opp.profit.netProfit).toBe(23_000n);
  });

  it("goes negative when the relay fee exceeds the spread", () => {
    const opp = evaluateCrossChain({
      buy: quote({chain: "base", chainId: 8453, venueKey: "uni", tokenIn: "USDC", tokenOut: "WETH", amountIn: 1_000_000n, amountOut: 500n}),
      sell: quote({chain: "arbitrum", chainId: 42161, venueKey: "uni", tokenIn: "WETH", tokenOut: "USDC", amountIn: 500n, amountOut: 1_010_000n}),
      gasPriceWeiOrigin: 0n,
      gasPriceWeiDestination: 0n,
      nativePriceOrigin: undefined,
      nativePriceDestination: undefined,
      relay: {impactBps: 124n, etaSeconds: 30}, // the measured Base->BSC corridor
    });
    expect(opp.profit.netProfit < 0n).toBe(true);
  });
});
