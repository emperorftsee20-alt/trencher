// Tests for the same-chain opportunity detector.
import {describe, expect, it, beforeEach} from "vitest";
import {detectSameChain} from "./detect.js";
import type {PriceQuote} from "../chains/types.js";

// MAX_SLIPPAGE_BPS from env (default 50) applies as a cost in every route.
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

describe("detectSameChain", () => {
  beforeEach(() => {
    process.env.MAX_SLIPPAGE_BPS = "50";
  });

  it("finds a cross-venue edge big enough to clear slippage", () => {
    // 1000 USDC buys 0.5 WETH on venue A; 0.5 WETH sells for 1020 USDC on venue B.
    // gross +2%; slippage 0.5%; gas 0 => net positive.
    const opps = detectSameChain(
      [
        quote({venueKey: "a", tokenIn: "USDC", tokenOut: "WETH", amountIn: 1_000_000_000n, amountOut: 500_000_000_000_000_000n}),
        quote({venueKey: "b", tokenIn: "WETH", tokenOut: "USDC", amountIn: 500_000_000_000_000_000n, amountOut: 1_020_000_000n}),
      ],
      new Map([[8453, 0n]]),
    );
    expect(opps).toHaveLength(1);
    const opp = opps[0]!;
    expect(opp.shape).toBe("same-chain");
    expect(opp.buy.venueKey).toBe("a");
    expect(opp.sell.venueKey).toBe("b");
    expect(opp.profit.netProfit > 0n).toBe(true);
  });

  it("ignores same-venue round trips", () => {
    const opps = detectSameChain(
      [
        quote({venueKey: "a", tokenIn: "USDC", tokenOut: "WETH", amountIn: 1n, amountOut: 1n}),
        quote({venueKey: "a", tokenIn: "WETH", tokenOut: "USDC", amountIn: 1n, amountOut: 2n}),
      ],
      new Map(),
    );
    expect(opps).toHaveLength(0);
  });

  it("rejects edges smaller than slippage", () => {
    // gross +0.1% < 0.5% slippage
    const opps = detectSameChain(
      [
        quote({venueKey: "a", amountIn: 1_000_000n, amountOut: 500n}),
        quote({venueKey: "b", tokenIn: "WETH", tokenOut: "USDC", amountIn: 500n, amountOut: 1_001_000n}),
      ],
      new Map([[8453, 0n]]),
    );
    expect(opps).toHaveLength(0);
  });

  it("accounts gas as a cost", () => {
    // gross +2% but 450k gas at 1 wei = 450000 base units eats it
    const opps = detectSameChain(
      [
        quote({amountIn: 1_000_000n, amountOut: 500n, venueKey: "a"}),
        quote({venueKey: "b", tokenIn: "WETH", tokenOut: "USDC", amountIn: 500n, amountOut: 1_020_000n}),
      ],
      new Map([[8453, 1n]]),
    );
    // gas 450000 vs gross 20000 => negative, no opportunity
    expect(opps).toHaveLength(0);
  });
});

afterEach(() => {
  if (originalEnv === undefined) delete process.env.MAX_SLIPPAGE_BPS;
  else process.env.MAX_SLIPPAGE_BPS = originalEnv;
});

import {afterEach} from "vitest";
