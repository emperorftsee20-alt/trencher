// Tests for the execution gate: the rules that decide whether anything is
// ever signed, in every combination that matters.
import {describe, expect, it, beforeEach, afterEach} from "vitest";
import {executionGate, planExecution} from "./pipeline.js";
import {resetEnvCache} from "../config/env.js";
import type {Opportunity} from "../arbitrage/detect.js";
import type {PriceQuote} from "../chains/types.js";
import type {ConnectedChain} from "../chains/types.js";

function quote(): PriceQuote {
  return {chain: "base", chainId: 8453, venueKey: "a", tokenIn: "USDC", tokenOut: "WETH", amountIn: 1n, amountOut: 1n, blockNumber: 1n, timestampMs: 0};
}

function opp(shape: "same-chain" | "cross-chain"): Opportunity {
  const q = quote();
  return {
    shape,
    originChain: "base",
    destinationChain: shape === "same-chain" ? "base" : "arbitrum",
    intermediate: "WETH",
    stable: "USDC",
    buy: q,
    sell: q,
    amountIn: 1n,
    profit: {netProfit: 1n, netBps: 1n, costs: {grossProfit: 1n, flashLoanFeeBps: 0n, dexFeeBps: 0n, relayFeeBps: 0n, gasCostBase: 0n, slippageBps: 0n}},
    needsRecheck: true,
  };
}

const keep = {PK: process.env.PRIVATE_KEY, AE: process.env.AUTO_EXECUTE, PR: process.env.PROFIT_RECEIVER};

describe("executionGate", () => {
  beforeEach(() => {
    delete process.env.PRIVATE_KEY;
    delete process.env.AUTO_EXECUTE;
    delete process.env.PROFIT_RECEIVER;
    resetEnvCache();
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(keep)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCache();
  });

  it("refuses with no key", () => {
    expect(executionGate()).toMatch(/PRIVATE_KEY/);
  });
  it("refuses with key but AUTO_EXECUTE unset", () => {
    process.env.PRIVATE_KEY = "0x" + "1".repeat(64);
    expect(executionGate()).toMatch(/AUTO_EXECUTE/);
  });
  it("refuses without PROFIT_RECEIVER", () => {
    process.env.PRIVATE_KEY = "0x" + "1".repeat(64);
    process.env.AUTO_EXECUTE = "true";
    expect(executionGate()).toMatch(/PROFIT_RECEIVER/);
  });
  it("arms with everything set", () => {
    process.env.PRIVATE_KEY = "0x" + "1".repeat(64);
    process.env.AUTO_EXECUTE = "true";
    process.env.PROFIT_RECEIVER = "0x0000000000000000000000000000000000000001";
    expect(executionGate()).toBeUndefined();
  });
});

describe("planExecution", () => {
  const chains = ["base", "arbitrum"].map((name) => ({
    def: {name},
    client: undefined,
  })) as unknown as ConnectedChain[];

  it("plans flash loan steps for a same-chain route", () => {
    const plan = planExecution(opp("same-chain"), chains);
    const kinds = plan.steps.map((s) => s.kind);
    expect(kinds).toEqual(["flashloan-borrow", "dex-buy", "dex-sell", "flashloan-repay", "profit-sweep"]);
  });

  it("plans relay steps for a cross-chain route", () => {
    const plan = planExecution(opp("cross-chain"), chains);
    const kinds = plan.steps.map((s) => s.kind);
    expect(kinds).toContain("relay-bridge");
    expect(kinds).toContain("relay-settle");
    expect(kinds.indexOf("relay-bridge")).toBeLessThan(kinds.indexOf("dex-sell"));
  });
});
