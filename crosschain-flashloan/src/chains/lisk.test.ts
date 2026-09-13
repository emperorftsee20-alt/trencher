// Lisk adapter + scanner pair-generation tests.
//
// The Lisk addresses below were probed live on 2026-09-13 (see lisk.ts
// header); these tests pin the registry data so a fat-fingered edit fails
// loudly instead of silently quoting the wrong pool.

import {describe, expect, it} from "vitest";
import {lisk} from "./lisk.js";
import {base} from "./base.js";
import {ethereum} from "./ethereum.js";
import type {ConnectedChain} from "./types.js";
import {pairsFor} from "../scanner/scanner.js";

function connected(def: typeof lisk): ConnectedChain {
  return {def, client: undefined as never};
}

describe("lisk registry", () => {
  it("exposes chainId 1135 and the canonical tokens", () => {
    expect(lisk.chainId).toBe(1135);
    expect(lisk.tokens.WETH?.address.toLowerCase()).toBe("0x4200000000000000000000000000000000000006");
    expect(lisk.tokens.USDT?.decimals).toBe(6);
    expect(lisk.tokens.USDC?.decimals).toBe(6);
    expect(lisk.tokens.USDT?.symbol).toBe("USD₮0");
    expect(lisk.tokens.USDC?.symbol).toBe("USDC.e");
  });

  it("registers LSK at the same address as Base (same-address bridge)", () => {
    const lskLisk = lisk.volatileTokens.find((t) => t.symbol === "LSK");
    const lskBase = base.volatileTokens.find((t) => t.symbol === "LSK");
    expect(lskLisk?.address.toLowerCase()).toBe("0xac485391eb2d7d88253a7f1ef18c37f4242d1a24");
    expect(lskBase?.address.toLowerCase()).toBe(lskLisk?.address.toLowerCase());
    expect(lskLisk?.decimals).toBe(18);
    expect(lskLisk?.probeAmount).toBe(100n * 10n ** 18n);
  });

  it("is capability-honest: no flash loans, no ZeroDev on Lisk", () => {
    expect(lisk.capabilities).toEqual({dexQuotes: true, flashLoans: false, relay: true, zeroDev: false});
  });

  it("pins a pool on every Lisk venue (no router exists there)", () => {
    for (const v of lisk.venues) {
      expect(v.pool).toBeDefined();
      expect(v.address.toLowerCase()).toBe(v.pool!.toLowerCase());
    }
  });
});

describe("pairsFor", () => {
  it("includes the LSK<->stable and LSK<->WETH pairs on Lisk", () => {
    const pairs = pairsFor(connected(lisk));
    const keys = pairs.map((p) => `${p.tokenIn.symbol}->${p.tokenOut.symbol}`);
    expect(keys).toContain("LSK->USDC.e");
    expect(keys).toContain("USDC.e->LSK");
    expect(keys).toContain("LSK->WETH");
    expect(keys).toContain("WETH->LSK");
    expect(keys).toContain("WETH->USDC.e");
  });

  it("sizes probes per token: stable legs 1000 units, LSK sell leg its probeAmount", () => {
    const pairs = pairsFor(connected(lisk));
    const stableBuy = pairs.find((p) => p.tokenIn.symbol === "USDC.e" && p.tokenOut.symbol === "LSK")!;
    expect(stableBuy.amountIn).toBe(1000n * 10n ** 6n);
    const lskSell = pairs.find((p) => p.tokenIn.symbol === "LSK" && p.tokenOut.symbol === "USDC.e")!;
    expect(lskSell.amountIn).toBe(100n * 10n ** 18n);
    const wethToLsk = pairs.find((p) => p.tokenIn.symbol === "WETH" && p.tokenOut.symbol === "LSK")!;
    expect(wethToLsk.amountIn).toBe(10n ** 17n); // 0.1 WETH — thin pools must not be swept
  });

  it("still produces the core WETH<->stable pair on chains without volatile tokens", () => {
    const pairs = pairsFor(connected(ethereum));
    const keys = pairs.map((p) => `${p.tokenIn.symbol}->${p.tokenOut.symbol}`);
    expect(keys).toEqual(["WETH->USDT", "USDT->WETH"]); // USDT preferred over USDC when both exist
  });

  it("quotes LSK against the chain's stable on Base (synth legs come from live quotes)", () => {
    const pairs = pairsFor(connected(base));
    const keys = pairs.map((p) => `${p.tokenIn.symbol}->${p.tokenOut.symbol}`);
    expect(keys).toContain("LSK->USDC");
    expect(keys).toContain("USDC->LSK");
    expect(keys).toContain("LSK->WETH");
  });
});
