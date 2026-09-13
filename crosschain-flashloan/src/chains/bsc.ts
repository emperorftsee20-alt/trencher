// BNB Smart Chain (BSC, chainId 56) definition.
//
// Probed live 2026-09-12 against the configured RPC (chainId 56 confirmed):
//   - PancakeSwap V2 Router 0x10ED43C718714eb63d5aA57B78B54704E256024E
//     (code present) — used through the V2-style quote path.
//   - PancakeSwap V3 QuoterV2 0x1b81D678ffb9C0263b24A97847620C99d213eB14
//     (code present).
//   - WBNB 0xbb4C…095c (symbol "WBNB"), USDC 0x8AC7…580d (symbol "USDC").
//   - Multicall3 at the universal address.
// Flash loans: PancakeSwap V3 flash accounting exists; capability marked
// false until a provider adapter is implemented and probed (no Morpho/Aave).
// Relay corridor quoted live in the parent repo: Base<->BSC ~-1.24% at small
// size — the detector accounts for it via live relay quotes, not this note.

import {bsc as bscViemChain} from "viem/chains";
import type {ChainDef} from "./types.js";

export const bsc: ChainDef = {
  name: "bsc",
  chainId: 56,
  viem: bscViemChain,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WBNB", decimals: 18, address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"},
    USDC: {symbol: "USDC", decimals: 18, address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d"},
    USDT: {symbol: "USDT", decimals: 18, address: "0x55d398326f99059fF775485246999027B3197955"},
  },
  stablePreference: ["USDT", "USDC"],
  volatileTokens: [], // none live-verified on this chain yet
  venues: [
    {
      key: "pancakeswapV3",
      kind: "pancakeswapV3",
      address: "0x1b81D678ffb9C0263b24A97847620C99d213eB14", // PCS V3 QuoterV2 (probed)
    },
    {
      key: "pancakeswapV2",
      kind: "uniswapV2",
      address: "0x10ED43C718714eb63d5aA57B78B54704E256024E", // PCS V2 Router (probed)
    },
  ],
  capabilities: {dexQuotes: true, flashLoans: false, relay: true, zeroDev: true},
};
