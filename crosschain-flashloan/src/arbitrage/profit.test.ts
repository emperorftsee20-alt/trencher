// Tests for the profit calculator — the formula the whole engine trusts.
import {describe, expect, it} from "vitest";
import {applyBps, calculateProfit, type CostBreakdown} from "./profit.js";

function costs(over: Partial<CostBreakdown> = {}): CostBreakdown {
  return {
    grossProfit: 0n,
    flashLoanFeeBps: 0n,
    dexFeeBps: 0n,
    relayFeeBps: 0n,
    gasCostBase: 0n,
    slippageBps: 0n,
    ...over,
  };
}

describe("calculateProfit", () => {
  it("nets positive when gross exceeds every cost", () => {
    // 1000 -> 1010 USDC, 0.05% flash fee, 20 bps relay, 0.5 USDC gas, 5 bps slippage
    const r = calculateProfit(
      1_000_000_000n, // 1000 USDC @6dp
      1_010_000_000n,
      costs({flashLoanFeeBps: 5n, relayFeeBps: 20n, gasCostBase: 500_000n, slippageBps: 5n}),
    );
    // flash 5bps of 1e9 = 500_000; relay 20bps = 2_000_000; gas 500_000; slip 5bps = 500_000
    expect(r.netProfit).toBe(10_000_000n - 3_500_000n);
    expect(r.netProfit > 0n).toBe(true);
  });

  it("goes negative when costs swallow the edge", () => {
    const r = calculateProfit(
      1_000_000n,
      1_000_500n, // +5 bps gross
      costs({flashLoanFeeBps: 5n, relayFeeBps: 20n}),
    );
    expect(r.netProfit < 0n).toBe(true);
  });

  it("charges costs on amountIn, not amountOut", () => {
    const r = calculateProfit(2n, 1_000_000n, costs({flashLoanFeeBps: 5n}));
    // flash fee = 2*5/10000 = 0 (integer truncation on small amounts)
    expect(r.netProfit).toBe(1_000_000n - 2n);
  });

  it("rejects zero amountIn", () => {
    expect(() => calculateProfit(0n, 1n, costs())).toThrow(/positive/);
  });

  it("rejects nonzero dexFeeBps (already inside AMM quotes)", () => {
    expect(() => calculateProfit(1n, 2n, costs({dexFeeBps: 30n}))).toThrow(/dexFeeBps/);
  });

  it("reports netBps scaled to amountIn", () => {
    const r = calculateProfit(10_000n, 10_100n, costs()); // +1%
    expect(r.netBps).toBe(100n);
  });
});

describe("applyBps", () => {
  it("integer-truncates", () => {
    expect(applyBps(10_000n, 5n)).toBe(5n); // 0.05% of 10000
    expect(applyBps(9999n, 5n)).toBe(4n); // floor(4.9995)
  });
  it("handles zero bps", () => {
    expect(applyBps(1_000_000n, 0n)).toBe(0n);
  });
});
