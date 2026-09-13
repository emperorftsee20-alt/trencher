// Ethereum mainnet chain definition.
//
// Addresses are the canonical, long-deployed ones (verified, not invented):
//   - Uniswap V2 Router02, V3 QuoterV2 (the offchain no-revert quoter is not
//     used because it is not reachable from every RPC; QuoterV2 staticcall is).
//   - SushiSwap Router02 shares the V2 shape.
// Flash loans: Morpho Blue (0 bps) and Aave V3 Pool (0.05%) — provider
// addresses live in flashloan/providers.ts next to the adapter that uses them.

import {mainnet} from "viem/chains";
import type {ChainDef} from "./types.js";

export const ethereum: ChainDef = {
  name: "ethereum",
  chainId: 1,
  viem: mainnet,
  rpcUrl: "", // filled by chains/index.ts from env
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WETH", decimals: 18, address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"},
    USDC: {symbol: "USDC", decimals: 6, address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"},
    USDT: {symbol: "USDT", decimals: 6, address: "0xdAC17F958D2ee523a2206206994597C13D831ec7"},
    DAI: {symbol: "DAI", decimals: 18, address: "0x6B175474E89094C44Da98b954EedeAC495271d0F"},
  },
  stablePreference: ["USDT", "USDC"],
  volatileTokens: [], // none live-verified on this chain yet
  venues: [
    {
      key: "uniswapV3",
      kind: "uniswapV3",
      address: "0xb27308f9F90D607463bb33eA1BeBb41C27CE5AB6", // QuoterV2
    },
    {
      key: "uniswapV2",
      kind: "uniswapV2",
      address: "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D", // Router02
    },
    {
      key: "sushiswapV2",
      kind: "sushiswapV2",
      address: "0xd9e1cE17f2641f24aE83637ab66a2cba4A6A1027", // SushiRouter (V2 shape)
    },
  ],
  capabilities: {dexQuotes: true, flashLoans: true, relay: true, zeroDev: true},
};
