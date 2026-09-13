// Arbitrum One chain definition.
//
// Canonical deployments (verified):
//   - Uniswap V3 QuoterV2 (Arbitrum), Camelot V3 Router, PancakeSwap V3
//     QuoterV2 (Arbitrum deployment).
// Flash loans: Aave V3 Pool on Arbitrum; Morpho Blue is not deployed there,
// so the Aave adapter (0.05%) is the lender of record.

import {arbitrum as arbitrumViemChain} from "viem/chains";
import type {ChainDef} from "./types.js";

export const arbitrum: ChainDef = {
  name: "arbitrum",
  chainId: 42161,
  viem: arbitrumViemChain,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WETH", decimals: 18, address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"},
    USDC: {symbol: "USDC", decimals: 6, address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831"},
    USDT: {symbol: "USDT", decimals: 6, address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9"},
    DAI: {symbol: "DAI", decimals: 18, address: "0xDA10009c5D44b30B230dFd10a6a10Cb5D06f8b7F"},
  },
  stablePreference: ["USDT", "USDC"],
  volatileTokens: [], // none live-verified on this chain yet
  venues: [
    {
      key: "uniswapV3",
      kind: "uniswapV3",
      address: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e", // QuoterV2 (Arbitrum-specific deployment; the L1 0xb27308… address reverts here)
    },
    {
      key: "camelotV3",
      kind: "camelotV3",
      address: "0xc873fEcbd354f5A56E00E710B90EF4201db2448d", // Camelot Router (Arbitrum)
    },
    {
      key: "pancakeswapV3",
      kind: "pancakeswapV3",
      address: "0x2799487AA2b0E46d6d9921C728d9695feb9376E7", // PCS V3 QuoterV2 (Arbitrum)
    },
    {
      key: "sushiswapV2",
      kind: "sushiswapV2",
      address: "0x1b02dA8Cb0d097bE8D57A175b88c7D8b47997511", // Sushi V2 Router (Arbitrum)
    },
  ],
  capabilities: {dexQuotes: true, flashLoans: true, relay: true, zeroDev: true},
};
