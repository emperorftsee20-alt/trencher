// Robinhood Chain (chainId 4663, Arbitrum-Orbit L2) definition.
//
// All addresses below were probed live on 2026-09-12 against the chain RPC
// (chainId 0x1237 confirmed). Read directly from live contracts:
//   - WETH  0x0bd7d308f8e1639fab988df18a8011f41eacad73 (symbol "WETH", 18 dec)
//   - USDG  0x5fc5360d0400a0fd4f2af552add042d716f1d168 (symbol "USDG", 6 dec —
//     re-probed: an earlier note said 18; the contract says 6)
//   - WETH/USDG Uniswap V3 pool 0x16679e2ac1a798865ecf1c1639e67693ddb1c220
//     (token0 WETH, token1 USDG, fee tier 50, tick ≈ −197917 → ~2530 USDG/WETH)
// The Uniswap V3 QuoterV2 at the canonical L1 address 0xb27308… carries code
// (2109 bytes) but returns empty data for every call, including factory() —
// the revert-based quoting machinery does not execute behind this RPC. The
// factory at 0x1F98…F984 likewise emits no PoolCreated logs. Quoting here is
// therefore pool-direct (slot0 spot) via the venue's `pool` field.
// Flash loans: no Morpho/Aave/Balancer deployment found; capability false.
// Cross-chain capital moves via Relay (chain supported per relay.link).

import {defineChain} from "viem";
import type {ChainDef} from "./types.js";

export const robinhoodViem = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: {default: {http: []}}, // filled from env at connect time
  blockExplorers: {
    default: {name: "Blockscout", url: "https://robinhoodchain.blockscout.com"},
  },
});

export const robinhood: ChainDef = {
  name: "robinhood",
  chainId: 4663,
  viem: robinhoodViem,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WETH", decimals: 18, address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73"},
    // The chain's de-facto USD unit is USDG — 6 decimals, like USDC elsewhere.
    USDC: {symbol: "USDG", decimals: 6, address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168"},
  },
  volatileTokens: [], // none live-verified on this chain yet
  venues: [
    {
      key: "uniswapV3",
      kind: "uniswapV3",
      address: "0xb27308f9F90D607463bb33eA1BeBb41C27CE5AB6", // QuoterV2 (deployed but inert behind this RPC)
      pool: "0x16679e2ac1a798865ecf1c1639e67693ddb1c220", // WETH/USDG fee-50 pool — slot0 spot quotes
    },
  ],
  capabilities: {dexQuotes: true, flashLoans: false, relay: true, zeroDev: true},
};
