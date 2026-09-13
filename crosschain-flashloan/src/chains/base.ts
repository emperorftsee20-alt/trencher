// Base chain definition.
//
// Addresses are the canonical Base deployments (verified against both the
// parent project's deployments.json, which probed them live, and public docs):
//   - Uniswap V3 QuoterV2, Aerodrome Router (V2-style + Slipstream CL).
//   - PancakeSwap V3 QuoterV2 (Base deployment).
// Flash loans: Morpho Blue on Base was measured by the parent project at
// 0 bps premium and is the preferred lender there.

import {base as baseViemChain} from "viem/chains";
import type {ChainDef} from "./types.js";

export const base: ChainDef = {
  name: "base",
  chainId: 8453,
  viem: baseViemChain,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {
    WETH: {symbol: "WETH", decimals: 18, address: "0x4200000000000000000000000000000000000006"},
    USDC: {symbol: "USDC", decimals: 6, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"},
    USDT: {symbol: "USDT", decimals: 6, address: "0xfde4C96c8593536E9F9973cbF3DF2A34796B7A3c"},
    DAI: {symbol: "DAI", decimals: 18, address: "0x50A579B0b1e053E8c8A4A6fCaC69B003BE22992a"},
  },
  stablePreference: ["USDC", "USDT"], // USDC is Base's dominant stable; USDT pools are thin
  volatileTokens: [
    // LSK on Base lives at the SAME address as on Lisk (same-address bridge,
    // verified live on both chains 2026-09-13). Liquidity sits in Aerodrome
    // Slipstream (CL) — no V2 pool exists, so quotes come pool-direct.
    {
      symbol: "LSK",
      decimals: 18,
      address: "0xac485391eb2d7d88253a7f1ef18c37f4242d1a24",
      probeAmount: 100n * 10n ** 18n, // 100 LSK sell-leg probe
    },
  ],
  venues: [
    {
      key: "uniswapV3",
      kind: "uniswapV3",
      address: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a", // QuoterV2 (Base)
    },
    {
      key: "aerodromeV2",
      kind: "aerodromeV2",
      address: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43", // Aerodrome Router
    },
    {
      key: "pancakeswapV3",
      kind: "pancakeswapV3",
      address: "0xB6cA2c2d6Bd47e34482b7a03312B1B79d0924e63", // PCS V3 QuoterV2 (Base)
    },
    {
      key: "sushiswapV2",
      kind: "sushiswapV2",
      address: "0x6BDED42c6DA8FBf0dEC0c176373AA3B59b1FD079", // Sushi V2 Router (Base)
    },
    {
      // Aerodrome Slipstream LSK/WETH 0.27% — probed live 2026-09-13: token0
      // WETH, token1 LSK, slot0 decodes with the plain V3 ABI. No V3 quoter
      // can see Slipstream pools, so address = pool and quotes are slot0 spot.
      key: "aerodromeSlipstream-lsk-weth",
      kind: "uniswapV3",
      address: "0x275BE3a43B66516e532BcaA36eE453EDd47614ea",
      pool: "0x275BE3a43B66516e532BcaA36eE453EDd47614ea",
    },
  ],
  capabilities: {dexQuotes: true, flashLoans: true, relay: true, zeroDev: true},
};
