// Scanner synthesis tests — pin the two-hop math that chains a live
// asset->WETH quote with a live WETH->stable quote. A previous version
// applied leg-1's rate instead of leg-2's, inflating outputs by ~1e6.

import {describe, expect, it} from "vitest";
import {synthesizeViaNative} from "./scanner.js";
import {lisk} from "../chains/lisk.js";
import type {PriceQuote} from "../chains/types.js";

function q(
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
  amountOut: bigint,
  decimalsIn = 18,
  decimalsOut = 18,
): PriceQuote {
  return {
    chain: "lisk",
    chainId: 1135,
    venueKey: "test",
    tokenIn,
    tokenOut,
    amountIn,
    amountOut,
    decimalsIn,
    decimalsOut,
    blockNumber: 1n,
    timestampMs: 0,
  };
}

describe("synthesizeViaNative", () => {
  it("chains asset->WETH->stable with leg-2's rate (no 1e6 blowup)", async () => {
    // 0.01 WBTC -> 0.2967 WETH; 1 WETH -> 304.86 USDC.e (6dp).
    // Expected: 0.2967 * 304.86 = 90.46 USDC.e for 0.01 WBTC in.
    const quotes = [
      q("WBTC", "WETH", 10n ** 6n, 2967n * 10n ** 14n, 8, 18),
      q("WETH", "USDC.e", 10n ** 18n, 304859640n, 18, 6),
    ];
    const chain = {def: lisk, client: undefined as never};
    const out = await synthesizeViaNative(chain, quotes);
    const wbtcSell = out.find((x) => x.tokenIn === "WBTC" && x.tokenOut === "USDC.e");
    expect(wbtcSell).toBeDefined();
    expect(wbtcSell!.amountIn).toBe(10n ** 6n);
    // 2967e14 * 304859640 / 1e18 = 90,453,065 base units (90.45 USDC.e)
    expect(wbtcSell!.amountOut).toBe((2967n * 10n ** 14n * 304859640n) / 10n ** 18n);
    expect(wbtcSell!.venueKey).toBe("synth(test+test)");
  });

  it("skips synthesis when a direct stable pool quote exists", async () => {
    const quotes = [
      q("LSK", "WETH", 10n ** 18n, 10n ** 16n),
      q("WETH", "USDC.e", 10n ** 18n, 10n ** 6n, 18, 6),
      q("LSK", "USDC.e", 10n ** 18n, 10n ** 5n, 18, 6), // direct pool present
    ];
    const chain = {def: lisk, client: undefined as never};
    const out = await synthesizeViaNative(chain, quotes);
    expect(out).toHaveLength(0);
  });

  it("synthesizes the buy direction stable->WETH->asset with leg-2's rate", async () => {
    // 1000 USDC.e -> 0.103 WETH; 0.1 WETH -> 764 LSK.
    // Expected: 0.103 * (764/0.1) = 787 LSK for 1000 USDC.e in.
    const quotes = [
      q("USDC.e", "WETH", 1000n * 10n ** 6n, 103n * 10n ** 15n, 6, 18),
      q("WETH", "LSK", 10n ** 17n, 764n * 10n ** 18n),
    ];
    const chain = {def: lisk, client: undefined as never};
    const out = await synthesizeViaNative(chain, quotes);
    const lskBuy = out.find((x) => x.tokenIn === "USDC.e" && x.tokenOut === "LSK");
    expect(lskBuy).toBeDefined();
    expect(lskBuy!.amountIn).toBe(1000n * 10n ** 6n);
    expect(lskBuy!.amountOut).toBe((103n * 10n ** 15n * 764n * 10n ** 18n) / 10n ** 17n);
  });
});
