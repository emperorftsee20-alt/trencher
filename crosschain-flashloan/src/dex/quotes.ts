// DEX quote adapters. Two families cover every venue in the chain registry:
//   - V2-style routers (Uniswap V2 / SushiSwap / Aerodrome / PancakeSwap V2):
//     getAmountsIn/getAmountsOut path quotes via staticcall.
//   - V3-style quoters (Uniswap V3 QuoterV2 / PancakeSwap V3 QuoterV2):
//     quoteExactInputSingle with the fee tier probed per pair.
// All calls are staticcalls — read-only by construction.

import type {PublicClient} from "viem";
import {encodeFunctionData, type Address} from "viem";
import type {ChainDef, Token, Venue} from "../chains/types.js";
import type {PriceQuote} from "../chains/types.js";

const UNISWAP_V2_ROUTER_ABI = [
  {
    name: "getAmountsOut",
    type: "function",
    stateMutability: "view",
    inputs: [
      {name: "amountIn", type: "uint256"},
      {name: "path", type: "address[]"},
    ],
    outputs: [{name: "", type: "uint256[]"}],
  },
] as const;

// Solidly-family routers (Aerodrome) take Route structs, not address[] paths.
const SOLIDLY_ROUTER_ABI = [
  {
    name: "getAmountsOut",
    type: "function",
    stateMutability: "view",
    inputs: [
      {name: "amountIn", type: "uint256"},
      {
        name: "routes",
        type: "tuple[]",
        components: [
          {name: "from", type: "address"},
          {name: "to", type: "address"},
          {name: "stable", type: "bool"},
          {name: "factory", type: "address"},
        ],
      },
    ],
    outputs: [{name: "", type: "uint256[]"}],
  },
] as const;

// Solidly V2 pool contracts expose getAmountOut directly — an exact CFMM
// quote including fees, no router needed. Used for deployments where no
// router address is known (Lisk's Solidly family) via the venue's `pool`.
const SOLIDLY_POOL_ABI = [
  {
    name: "getAmountOut",
    type: "function",
    stateMutability: "view",
    inputs: [
      {name: "amountIn", type: "uint256"},
      {name: "tokenIn", type: "address"},
    ],
    outputs: [{name: "amountOut", type: "uint256"}],
  },
] as const;

/** Solidly factory per chain — required by the Route struct. */
const SOLIDLY_FACTORIES: Record<number, `0x${string}`> = {
  8453: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da", // Aerodrome (Base)
};

const QUOTER_V2_ABI = [
  {
    name: "quoteExactInputSingle",
    type: "function",
    stateMutability: "nonpayable", // QuoterV2 reverts internally and parses; still a staticcall
    inputs: [
      {name: "params", type: "tuple", components: [
        {name: "tokenIn", type: "address"},
        {name: "tokenOut", type: "address"},
        {name: "amountIn", type: "uint256"},
        {name: "fee", type: "uint24"},
        {name: "sqrtPriceLimitX96", type: "uint160"},
      ]},
    ],
    outputs: [
      {name: "amountOut", type: "uint256"},
      {name: "sqrtPriceX96After", type: "uint160"},
      {name: "initializedTicksCrossed", type: "uint32"},
      {name: "gasEstimate", type: "uint256"},
    ],
  },
] as const;

const POOL_STATE_ABI = [
  {
    name: "slot0",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [
      {name: "sqrtPriceX96", type: "uint160"},
      {name: "tick", type: "int24"},
    ],
  },
  {
    name: "token0",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "address"}],
  },
  {
    name: "token1",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{name: "", type: "address"}],
  },
] as const;

/** Process-wide cache of pool -> [token0, token1]; static per deployment. */
const POOL_TOKENS_CACHE = new Map<string, [`0x${string}`, `0x${string}`]>();

/**
 * The pair a pool actually holds, or undefined when unreadable. Pool-direct
 * quotes MUST be gated on this: getAmountOut(amountIn, tokenIn) and slot0
 * happily answer for a pair the pool does not serve, silently mislabeling
 * the output token.
 */
async function poolPairOf(
  client: PublicClient,
  pool: `0x${string}`,
): Promise<[`0x${string}`, `0x${string}`] | undefined> {
  const key = `${client.chain?.id ?? 0}:${pool.toLowerCase()}`;
  const cached = POOL_TOKENS_CACHE.get(key);
  if (cached) return cached;
  try {
    const [t0, t1] = await Promise.all([
      client.readContract({address: pool, abi: POOL_STATE_ABI, functionName: "token0"}),
      client.readContract({address: pool, abi: POOL_STATE_ABI, functionName: "token1"}),
    ]);
    const pair: [`0x${string}`, `0x${string}`] = [t0, t1];
    POOL_TOKENS_CACHE.set(key, pair);
    return pair;
  } catch {
    return undefined;
  }
}

/** True when the pool serves exactly this token pair (either direction). */
async function poolServesPair(
  client: PublicClient,
  pool: `0x${string}`,
  a: `0x${string}`,
  b: `0x${string}`,
): Promise<boolean> {
  const pair = await poolPairOf(client, pool);
  if (!pair) return false;
  const [t0, t1] = pair;
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  return (t0.toLowerCase() === al && t1.toLowerCase() === bl) || (t0.toLowerCase() === bl && t1.toLowerCase() === al);
}

/**
 * Spot-quote a V3 pool directly from its live slot0 state — no quoter needed.
 * Used when a chain's QuoterV2 is deployed but inert (Robinhood Chain), or as
 * a cross-check. Price impact is approximated linearly; quotes are for
 * scanning/detection, not final execution sizing.
 */
async function quoteV3PoolSpot(
  client: PublicClient,
  chain: ChainDef,
  venue: Venue,
  tokenIn: Token,
  tokenOut: Token,
  amountIn: bigint,
): Promise<PriceQuote | undefined> {
  if (!venue.pool) return undefined;
  const blockNumber = await client.getBlockNumber().catch(() => 0n);
  try {
    if (!(await poolServesPair(client, venue.pool, tokenIn.address, tokenOut.address))) {
      return undefined; // this pool holds a different pair — no mislabeled quotes
    }
    // Read slot0 + token0 in one round-trip pair; failures mean the pool
    // address is wrong or the RPC can't serve state — bail to no quote.
    const [slot0, token0] = await Promise.all([
      client.readContract({address: venue.pool, abi: POOL_STATE_ABI, functionName: "slot0"}),
      client.readContract({address: venue.pool, abi: POOL_STATE_ABI, functionName: "token0"}),
    ]);
    // slot0 returns the pre-fee raw price; token0/token1 ordering decides direction.
    const inIsToken0 = token0.toLowerCase() === tokenIn.address.toLowerCase();
    // raw price = token1 per token0 = sqrtPriceX96² / 2¹⁹². s² is ~164 bits, so
    // computing the price as an integer first would floor to zero — multiply
    // the amount through BEFORE dividing, keeping everything in one fraction:
    //   token0→token1: amountOut = amountIn · s² / 2¹⁹²
    //   token1→token0: amountOut = amountIn · 2¹⁹² / s²
    const s = slot0[0];
    const Q192 = 1n << 192n;
    const ss = s * s; // ~164 bits; amountIn·ss stays < 2²⁵⁶ for sane sizes
    const amountOut = inIsToken0 ? (amountIn * ss) / Q192 : (amountIn * Q192) / ss;
    if (amountOut === 0n) return undefined;
    return {
      chain: chain.name as PriceQuote["chain"],
      chainId: chain.chainId,
      venueKey: venue.key,
      tokenIn: tokenIn.symbol,
      tokenOut: tokenOut.symbol,
      amountIn,
      amountOut,
      decimalsIn: tokenIn.decimals,
      decimalsOut: tokenOut.decimals,
      blockNumber,
      timestampMs: Date.now(),
    };
  } catch {
    return undefined;
  }
}

/** Fee tiers tried for V3 quotes, cheapest-first probing order (number for ABI). */
export const V3_FEE_TIERS = [500, 3000, 100, 10_000] as const;

/** Decode the tail of a uint256[] getAmountsOut result: the LAST element is amountOut. */
function decodeAmountsOutTail(data: `0x${string}`): bigint | undefined {
  // uint256[] head: offset(32) length(32) then elements. getAmountsOut echoes
  // amountIn as the FIRST element; the LAST element is the actual amountOut.
  const h = data.slice(2);
  if (h.length < 64 * 4) return undefined;
  // Layout in 32-byte words: h[0:64]=offset, h[64:128]=length, then elements:
  // element j occupies h[128+64j : 128+64(j+1)].
  const len = Number(BigInt("0x" + h.slice(64, 128)));
  if (len < 2 || h.length < 128 + 64 * len) return undefined;
  return BigInt("0x" + h.slice(128 + 64 * (len - 1), 128 + 64 * len));
}

async function quoteV2(
  client: PublicClient,
  chain: ChainDef,
  venue: Venue,
  tokenIn: Token,
  tokenOut: Token,
  amountIn: bigint,
): Promise<PriceQuote | undefined> {
  const blockNumber = await client.getBlockNumber().catch(() => 0n);

  // Pool-direct first when the venue pins a Solidly pool (Lisk has no known
  // router): pool.getAmountOut is the exact on-chain CFMM math, fees in.
  // Gated on the pool actually serving this pair — getAmountOut would happily
  // answer for the pool's own pair, mislabeled as the requested one.
  if (venue.kind === "aerodromeV2" && venue.pool) {
    if (await poolServesPair(client, venue.pool, tokenIn.address, tokenOut.address)) {
      const raw = await client
        .call({
          to: venue.pool,
          data: encodeFunctionData({
            abi: SOLIDLY_POOL_ABI,
            functionName: "getAmountOut",
            args: [amountIn, tokenIn.address],
          }),
        })
        .catch(() => undefined);
      if (raw?.data && raw.data !== "0x" && raw.data.length >= 2 + 64) {
        const amountOut = BigInt("0x" + raw.data.slice(2, 2 + 64));
        if (amountOut > 0n) {
          return {
            chain: chain.name as PriceQuote["chain"],
            chainId: chain.chainId,
            venueKey: venue.key,
            tokenIn: tokenIn.symbol,
            tokenOut: tokenOut.symbol,
            amountIn,
            amountOut,
            decimalsIn: tokenIn.decimals,
            decimalsOut: tokenOut.decimals,
            blockNumber,
            timestampMs: Date.now(),
          };
        }
      }
    }
    // Pool-direct failed (wrong pair for this pool, or dead RPC path) — fall
    // through to the router path; a chain with a router may still price it.
  }

  const solidlyFactory = SOLIDLY_FACTORIES[chain.chainId];
  const isSolidly = venue.kind === "aerodromeV2" && solidlyFactory !== undefined;
  const data = isSolidly
    ? encodeFunctionData({
        abi: SOLIDLY_ROUTER_ABI,
        functionName: "getAmountsOut",
        args: [amountIn, [{from: tokenIn.address, to: tokenOut.address, stable: false, factory: solidlyFactory}]],
      })
    : encodeFunctionData({
        abi: UNISWAP_V2_ROUTER_ABI,
        functionName: "getAmountsOut",
        args: [amountIn, [tokenIn.address, tokenOut.address]],
      });
  const raw = await client
    .call({
      to: venue.address,
      data,
    })
    .catch(() => undefined);
  if (!raw?.data || raw.data === "0x") return undefined;
  const amountOut = decodeAmountsOutTail(raw.data);
  if (amountOut === undefined || amountOut === 0n) return undefined;
  return {
    chain: chain.name as PriceQuote["chain"],
    chainId: chain.chainId,
    venueKey: venue.key,
    tokenIn: tokenIn.symbol,
    tokenOut: tokenOut.symbol,
    amountIn,
    amountOut,
    decimalsIn: tokenIn.decimals,
    decimalsOut: tokenOut.decimals,
    blockNumber,
    timestampMs: Date.now(),
  };
}

async function quoteV3(
  client: PublicClient,
  chain: ChainDef,
  venue: Venue,
  tokenIn: Token,
  tokenOut: Token,
  amountIn: bigint,
): Promise<PriceQuote | undefined> {
  const blockNumber = await client.getBlockNumber().catch(() => 0n);
  let best: PriceQuote | undefined;
  for (const fee of V3_FEE_TIERS) {
    const data = encodeFunctionData({
      abi: QUOTER_V2_ABI,
      functionName: "quoteExactInputSingle",
      args: [{tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn, fee, sqrtPriceLimitX96: 0n}],
    });
    const raw = await client
      .call({to: venue.address, data})
      .catch(() => undefined);
    if (!raw?.data || raw.data.length < 2 + 64) continue;
    const amountOut = BigInt("0x" + raw.data.slice(2, 2 + 64));
    if (amountOut === 0n) continue;
    if (!best || amountOut > best.amountOut) {
      best = {
        chain: chain.name as PriceQuote["chain"],
        chainId: chain.chainId,
        venueKey: venue.key,
        tokenIn: tokenIn.symbol,
        tokenOut: tokenOut.symbol,
        amountIn,
        amountOut,
        decimalsIn: tokenIn.decimals,
        decimalsOut: tokenOut.decimals,
        feeTier: fee,
        blockNumber,
        timestampMs: Date.now(),
      };
    }
  }
  return best;
}

/** Quote one venue. Returns undefined when the venue cannot price the pair. */
export async function quoteVenue(
  client: PublicClient,
  chain: ChainDef,
  venue: Venue,
  tokenIn: Token,
  tokenOut: Token,
  amountIn: bigint,
): Promise<PriceQuote | undefined> {
  switch (venue.kind) {
    case "uniswapV2":
    case "sushiswapV2":
    case "aerodromeV2":
      return quoteV2(client, chain, venue, tokenIn, tokenOut, amountIn);
    case "uniswapV3":
    case "pancakeswapV3":
    case "camelotV3": {
      // Pure pool-direct venue (address points at the pool itself): no quoter
      // can price it — go straight to slot0 spot (Slipstream/Algebra pools,
      // quoter-less chains).
      if (venue.pool && venue.address.toLowerCase() === venue.pool.toLowerCase()) {
        return quoteV3PoolSpot(client, chain, venue, tokenIn, tokenOut, amountIn);
      }
      const quoter = await quoteV3(client, chain, venue, tokenIn, tokenOut, amountIn);
      if (quoter) return quoter;
      // Quoter dead or pair absent on every fee tier — fall back to pool-direct
      // spot when the venue pins a pool address.
      return quoteV3PoolSpot(client, chain, venue, tokenIn, tokenOut, amountIn);
    }
    default:
      return undefined;
  }
}

/** Quote every venue on a chain for a pair; best quote first. */
export async function quoteAllVenues(
  client: PublicClient,
  chain: ChainDef,
  tokenIn: Token,
  tokenOut: Token,
  amountIn: bigint,
): Promise<PriceQuote[]> {
  const settled = await Promise.allSettled(
    chain.venues.map((v) => quoteVenue(client, chain, v, tokenIn, tokenOut, amountIn)),
  );
  const quotes: PriceQuote[] = [];
  for (const s of settled) if (s.status === "fulfilled" && s.value) quotes.push(s.value);
  quotes.sort((a, b) => (a.amountOut < b.amountOut ? 1 : a.amountOut > b.amountOut ? -1 : 0));
  return quotes;
}

export type {Address};
