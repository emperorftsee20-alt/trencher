// Tests for the flash-loan provider selection policy: the chain -> provider
// map is a safety-critical decision (it decides which contract gets trusted
// with the whole notional), so pin it.
import {describe, expect, it} from "vitest";
import {bestProviderFor, aaveV3, morphoBlue} from "./providers.js";
import {createPublicClient, http} from "viem";
import {mainnet, base, arbitrum, bsc} from "viem/chains";

function clientFor(chainId: number) {
  const chain = {1: mainnet, 8453: base, 42161: arbitrum, 56: bsc}[chainId] ?? mainnet;
  return createPublicClient({chain, transport: http("http://localhost:1")});
}

describe("bestProviderFor", () => {
  it("picks Morpho Blue (0 bps) on Ethereum", async () => {
    const p = bestProviderFor(clientFor(1), 1);
    expect(p?.id).toBe("morpho-blue");
    expect(await p!.feeBps("0x0000000000000000000000000000000000000001")).toBe(0n);
  });
  it("picks Morpho Blue on Base", () => {
    expect(bestProviderFor(clientFor(8453), 8453)?.id).toBe("morpho-blue");
  });
  it("picks Aave V3 on Arbitrum", async () => {
    const p = bestProviderFor(clientFor(42161), 42161);
    expect(p?.id).toBe("aave-v3");
    expect(await p!.feeBps("0x0000000000000000000000000000000000000001")).toBe(5n);
  });
  it("returns NO provider on BSC (nothing verified to trust)", () => {
    expect(bestProviderFor(clientFor(56), 56)).toBeUndefined();
  });
});

describe("provider calldata", () => {
  it("morpho borrow targets the FlashLoan contract", async () => {
    const p = morphoBlue(clientFor(1), 1);
    const tx = await p.borrow({
      token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      amount: 1_000_000n,
      callbackTarget: "0x0000000000000000000000000000000000000001",
      callbackData: "0x",
    });
    expect(tx.to).toBe("0xb023D6E3ec559f1d9f6df0983f7549e5Ec8fBb57");
    expect(tx.data).toMatch(/^0x[0-9a-f]+$/);
  });
  it("aave borrow calls flashLoanSimple", async () => {
    const p = aaveV3(clientFor(42161), 42161);
    const tx = await p.borrow({
      token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      amount: 1_000_000n,
      callbackTarget: "0x0000000000000000000000000000000000000001",
      callbackData: "0x",
    });
    expect(tx.to).toBe("0x794a61358D6845594F94dc1DB02A252b5b4814aD");
    // flashLoanSimple(address,address,uint256,bytes,uint16) selector
    expect(tx.data.startsWith("0x42b0b77c")).toBe(true);
  });
  it("neither provider needs an explicit repay step (lenders pull)", async () => {
    const m = await morphoBlue(clientFor(1), 1).repay({token: "0x" + "0".repeat(40), amount: 1n, premiumBps: 0n});
    expect(m.data).toBeNull();
    const a = await aaveV3(clientFor(1), 1).repay({token: "0x" + "0".repeat(40), amount: 1n, premiumBps: 5n});
    expect(a.data).toBeNull();
  });
});
