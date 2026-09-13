// Lisk L2 (chainId 1135) definition.
//
// Every address below was probed live on 2026-09-13 against the public RPC
// https://rpc.api.lisk.com (eth_chainId -> 0x46f = 1135). Read directly from
// live contracts, never copied from a listing:
//   - WETH   0x4200000000000000000000000000000000000006 (OP-stack canonical, 18 dec)
//   - USD₮0  0x43f2376d5d03553ae72f4a8093bbe9de4336eb08 (symbol "USD₮0", 6 dec) -> USDT slot
//   - USDC.e 0xf242275d3a6527d877f2c927a82d9b057609cc71 (symbol "USDC.e", 6 dec) -> USDC slot
//   - LSK    0xac485391eb2d7d88253a7f1ef18c37f4242d1a24 (symbol "LSK", 18 dec).
//     NOTE: the identical address serves LSK on Base (same-address bridging),
//     which makes the cross-chain token mapping exact for Lisk<->Base.
//   - WBTC   0x03c7054bcb39f7b2e5b2c7acb37583e32d70cfa3 (symbol "WBTC", 8 dec)
// DEX surface (all discovered via GeckoTerminal and then probed on-chain):
//   - Solidly-V2 family (GT dex "velodrome-finance-v2-lisk", factory
//     0x31832f2a97fd20664d76cc421207669b55ce4bc0 — name() reverts, identity
//     unconfirmed, but the pools are live Solidly V2 with getAmountOut).
//     No router address is known for this deployment, so venues quote
//     pool-direct via pool.getAmountOut(amountIn, tokenIn) — an exact CFMM
//     quote including fees.
//   - Slipstream-style CL pools (GT dex "velodrome-finance-slipstream-lisk"):
//     slot0()/token0() decode with the plain Uniswap-V3 ABI, so they are
//     quoted pool-direct via slot0 spot.
// Flash loans: no Morpho/Aave/Balancer deployment found on 1135 — capability
// false; the flash-loan registry returns no provider for this chain.
// Relay: api.relay.link returns executable steps for 1135<->8453 native ETH
// (probed live), but NO route for the LSK token — LSK cross-chain moves are
// therefore NOT_EXECUTABLE via Relay and the engine must say so.
// ZeroDev: the shared ZeroDev RPC answers "No API provider supports the
// requested chainId" for /chain/1135 — no sponsored execution here.

import {defineChain} from "viem";
import type {ChainDef} from "./types.js";

export const liskViem = defineChain({
  id: 1135,
  name: "Lisk",
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: {default: {http: ["https://rpc.api.lisk.com"]}},
  blockExplorers: {default: {name: "Blockscout", url: "https://blockscout.lisk.com"}},
});

export const lisk: ChainDef = {
  name: "lisk",
  chainId: 1135,
  viem: liskViem,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WETH", decimals: 18, address: "0x4200000000000000000000000000000000000006"},
    USDC: {symbol: "USDC.e", decimals: 6, address: "0xf242275d3a6527d877f2c927a82d9b057609cc71"},
    USDT: {symbol: "USD₮0", decimals: 6, address: "0x43f2376d5d03553ae72f4a8093bbe9de4336eb08"},
  },
  stablePreference: ["USDC", "USDT"], // liquidity sits in USDC.e pools; USD₮0/WETH slot0 does not decode
  volatileTokens: [
    {
      symbol: "LSK",
      decimals: 18,
      address: "0xac485391eb2d7d88253a7f1ef18c37f4242d1a24",
      probeAmount: 100n * 10n ** 18n, // 100 LSK sell-leg probe
    },
    {
      symbol: "WBTC",
      decimals: 8,
      address: "0x03c7054bcb39f7b2e5b2c7acb37583e32d70cfa3",
      probeAmount: 10n ** 6n, // 0.01 WBTC probe
    },
  ],
  venues: [
    // Solidly V2 pools — pool-direct getAmountOut quotes (no router on this chain).
    {
      key: "solidlyV2-lsk-weth",
      kind: "aerodromeV2",
      address: "0x79a7dbf4d7ea058f0d3b94db7ff86f1c1a7bdb25", // LSK/WETH pool
      pool: "0x79a7dbf4d7ea058f0d3b94db7ff86f1c1a7bdb25",
    },
    {
      key: "solidlyV2-weth-usdce",
      kind: "aerodromeV2",
      address: "0x5c2bb5fcb384d7244e5892926985bf5ec6ce3488", // WETH/USDC.e pool
      pool: "0x5c2bb5fcb384d7244e5892926985bf5ec6ce3488",
    },
    {
      key: "solidlyV2-lsk-usdce",
      kind: "aerodromeV2",
      address: "0x4829628e04a142424b9a679347c2ea2d6a0351e0", // LSK/USDC.e pool (thin)
      pool: "0x4829628e04a142424b9a679347c2ea2d6a0351e0",
    },
    // Slipstream CL pools — slot0 spot quotes (no quoter contract known).
    {
      key: "slipstream-lsk-weth",
      kind: "uniswapV3",
      address: "0xa913882766af5ffd34e72bdd646e8e8957fe1842", // LSK/WETH 0.27%
      pool: "0xa913882766af5ffd34e72bdd646e8e8957fe1842",
    },
    {
      key: "slipstream-usdt0-weth",
      kind: "uniswapV3",
      address: "0x915e897daffbf232991a9ac1a35240318bf7e65d", // USD₮0/WETH 0.05%
      pool: "0x915e897daffbf232991a9ac1a35240318bf7e65d",
    },
    {
      key: "slipstream-wbtc-weth",
      kind: "uniswapV3",
      address: "0xdc1479fd1db51ca0079cecfaa879232e168c8246", // WBTC/WETH 0.27%
      pool: "0xdc1479fd1db51ca0079cecfaa879232e168c8246",
    },
  ],
  capabilities: {dexQuotes: true, flashLoans: false, relay: true, zeroDev: false},
};
