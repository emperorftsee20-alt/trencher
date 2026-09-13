// Tests for the live-execution param builder: route shape, provider routing,
// and refusal paths (wrong chain, missing fee tier, unknown venue).
import {describe, expect, it, beforeEach, afterEach} from "vitest";
import {buildArbParams, Provider, SwapType} from "./live.js";
import {resetEnvCache} from "../config/env.js";
import type {Opportunity} from "../arbitrage/detect.js";
import type {PriceQuote, ConnectedChain, ChainDef} from "../chains/types.js";
import type {PublicClient} from "viem";
import {base as baseViemChain} from "viem/chains";

function quote(over: Partial<PriceQuote>): PriceQuote {
  return {
    chain: "base",
    chainId: 8453,
    venueKey: "uniswapV3",
    tokenIn: "USDC",
    tokenOut: "WETH",
    amountIn: 1_000_000n,
    amountOut: 393_215_000_000_000_000n,
    decimalsIn: 6,
    decimalsOut: 18,
    feeTier: 500,
    blockNumber: 1n,
    timestampMs: 0,
    ...over,
  };
}

function opp(over: Partial<Opportunity>): Opportunity {
  const buy = quote({venueKey: "uniswapV3", tokenIn: "USDC", tokenOut: "WETH", feeTier: 500});
  const sell = quote({venueKey: "aerodromeV2", tokenIn: "WETH", tokenOut: "USDC", feeTier: undefined});
  return {
    shape: "same-chain",
    originChain: "base",
    destinationChain: "base",
    intermediate: "WETH",
    stable: "USDC",
    buy,
    sell,
    amountIn: 1_000_000n,
    profit: {netProfit: 1n, netBps: 1n, costs: {grossProfit: 1n, flashLoanFeeBps: 0n, dexFeeBps: 0n, relayFeeBps: 0n, gasCostBase: 0n, slippageBps: 0n}},
    needsRecheck: true,
    ...over,
  };
}

const baseDef: ChainDef = {
  name: "base",
  chainId: 8453,
  viem: baseViemChain,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WETH", decimals: 18, address: "0x4200000000000000000000000000000000000006"},
    USDC: {symbol: "USDC", decimals: 6, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"},
  },
  venues: [],
  capabilities: {dexQuotes: true, flashLoans: true, relay: true, zeroDev: true},
};

const chain = {def: baseDef, client: {} as unknown as PublicClient} as unknown as ConnectedChain;

const keep = {PR: process.env.PROFIT_RECEIVER};

describe("buildArbParams", () => {
  beforeEach(() => {
    process.env.PROFIT_RECEIVER = "0xC714a30622c30aB9D0Eadf63A67DD0C44599328e";
    resetEnvCache();
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(keep)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCache();
  });

  it("builds a Morpho route with V3 buy (fee 500) and solidly V2 sell", () => {
    const r = buildArbParams(opp({}), chain);
    expect(r.ok).toBe(true);
    const p = r.params!;
    expect(p.provider).toBe(Provider.MORPHO);
    expect(p.providerAddr).toBe("0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb");
    expect(p.asset).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(p.minProfit).toBe(0n); // break-even floor (atomic route)
    expect(p.profitReceiver.toLowerCase()).toBe("0xc714a30622c30ab9d0eadf63a67dd0c44599328e");
    expect(p.route).toHaveLength(2);
    expect(p.route[0]!.stype).toBe(SwapType.UNIV3_EXACT_IN_SINGLE);
    expect(p.route[0]!.fee).toBe(500);
    expect(p.route[1]!.stype).toBe(SwapType.SOLIDLY_V2);
    expect(p.route[1]!.solidlyFactory).toBe("0x420DD381b31aEf6683db6B902084cB0FFECe40Da");
    // route endpoints close the loop back to the borrowed asset
    expect(p.route[0]!.tokenIn).toBe(p.asset);
    expect(p.route[1]!.tokenOut).toBe(p.asset);
    expect(p.route[0]!.tokenOut).toBe(p.route[1]!.tokenIn);
  });

  it("refuses a V3 leg with no recorded fee tier", () => {
    const o = opp({});
    o.buy.feeTier = undefined; // simulate a V3 quote that lost its tier
    const r = buildArbParams(o, chain);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/fee tier|router/i);
  });

  it("refuses chains without an executor deployment", () => {
    const o = opp({originChain: "arbitrum", destinationChain: "arbitrum"});
    const arbChain = {def: {...baseDef, name: "arbitrum", chainId: 42161}, client: chain.client} as ConnectedChain;
    const r = buildArbParams(o, arbChain);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/no FlashExecutor/);
  });

  it("refuses cross-chain shapes (not atomic, not executable today)", () => {
    const r = buildArbParams(opp({shape: "cross-chain", destinationChain: "arbitrum"}), chain);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/same-chain/);
  });
});
