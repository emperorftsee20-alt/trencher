// Shared chain types. A ChainDef is the single record the rest of the engine
// consumes: identity, RPC wiring, canonical tokens, and capabilities. Chains
// without EVM flash-loan or DEX support (BSV) are still first-class here —
// the capability flags drive what the scanner/execution pipeline attempts.

import type {PublicClient, Chain as ViemChain} from "viem";

/** Token registry entry. Addresses must be canonical (checksums verified at load). */
export interface Token {
  symbol: string;
  decimals: number;
  address: `0x${string}`;
}

/** A DEX venue the scanner can quote against. */
export interface Venue {
  key: string;
  kind:
    | "uniswapV2"
    | "uniswapV3"
    | "aerodromeV2"
    | "aerodromeSlipstream"
    | "pancakeswapV3"
    | "curveStableSwapNg"
    | "sushiswapV2"
    | "camelotV3";
  /** Router (V2-style) or QuoterV2 (V3-style) contract the adapter staticcalls. */
  address: `0x${string}`;
  /**
   * Direct V3 pool address. When set and the QuoterV2 path yields nothing
   * (e.g. Robinhood Chain, whose quoter contracts return empty data), the
   * adapter falls back to quoting this pool from live slot0 state. Also set
   * for CL pools that no registered QuoterV2 can see (Aerodrome Slipstream,
   * Lisk Slipstream) — `address` then points at the pool itself.
   */
  pool?: `0x${string}`;
}

/** What a chain can actually do, probed at runtime, not assumed. */
export interface ChainCapabilities {
  /** EVM DEX quotes available (has at least one venue with a working router). */
  dexQuotes: boolean;
  /** A working flash-loan provider exists on this chain. */
  flashLoans: boolean;
  /** Relay.link supports this chain as origin/destination. */
  relay: boolean;
  /** ZeroDev supports sponsored execution on this chain. */
  zeroDev: boolean;
}

/** Registry key for a chain's core tokens (wrapped native + stables). */
export type CoreToken = "WETH" | "USDC" | "USDT" | "DAI";

/**
 * A discovered volatile asset with real on-chain liquidity (LSK, WBTC, ...).
 * Registered per chain after live probing — the scanner quotes every one of
 * these against the chain's stable and wrapped native, so the same asset is
 * price-compared across chains instead of only WETH/USDC.
 */
export interface VolatileToken extends Token {
  /**
   * Probe size for the asset->stable sell leg, in base units. Chosen so the
   * quote does not sweep a thin pool (e.g. 100 LSK, not 10_000).
   */
  probeAmount: bigint;
}

export interface ChainDef {
  /** Canonical lowercase name used in config + logs. */
  name: string;
  chainId: number;
  /** viem chain shape (only the fields we consume; some chains are not in viem). */
  viem: ViemChain;
  rpcUrl: string;
  /** Multicall3 address (0xcA11bde05977b3631167028862bE2a173976CA11 on every major EVM chain). */
  multicall3: `0x${string}`;
  tokens: Partial<Record<CoreToken, Token>>;
  /**
   * Which stable the scanner prices assets against, in preference order —
   * set from the chain's actual liquidity (USDT on Ethereum/Arbitrum/BSC,
   * USDC on Base, USDC.e on Lisk, USDG on Robinhood). Defaults to USDC.
   */
  stablePreference?: ReadonlyArray<CoreToken>;
  /** Live-probed volatile assets; empty when the chain has none verified. */
  volatileTokens: VolatileToken[];
  venues: Venue[];
  capabilities: ChainCapabilities;
}

export type ChainName = "ethereum" | "base" | "arbitrum" | "lisk" | "robinhood" | "bsc" | "core";

export interface ConnectedChain {
  def: ChainDef;
  client: PublicClient;
}

/** A priced pair observation from the scanner. */
export interface PriceQuote {
  chain: ChainName;
  chainId: number;
  venueKey: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  amountOut: bigint;
  /** Decimals of tokenIn / tokenOut (same pair family, e.g. 18 WETH / 6 USDC). */
  decimalsIn: number;
  decimalsOut: number;
  /** V3 fee tier that produced this quote (500/3000/100/10000); 0 for V2 legs. */
  feeTier?: number;
  blockNumber: bigint;
  timestampMs: number;
}
