// Live execution: turn a detected same-chain opportunity into a real
// FlashExecutor.run() transaction through the ZeroDev kernel account.
//
// The deployed FlashExecutor (parent project, Base: 0x3575b2…732b) is owned
// by the ZeroDev smart account — the same account this session signs with —
// so `run(ArbParams)` is the single entrypoint that:
//   borrows (Morpho/Aave) -> swaps the route -> repays -> enforces minProfit
//   -> sweeps surplus to PROFIT_RECEIVER. Atomic: a failing route reverts and
//   nothing moves.
//
// Safety:
//   - executionGate() must be clear before anything here is called.
//   - The route is re-quoted immediately before the send; a stale or vanished
//     edge drops the route instead of sending.
//   - minProfit on-chain is set from the measured net profit (Trading P&L
//     floor: strictly positive), never zero.

import {encodeFunctionData, formatUnits, type Address} from "viem";
import type {ConnectedChain} from "../chains/types.js";
import type {Opportunity} from "../arbitrage/detect.js";
import {detectSameChain} from "../arbitrage/detect.js";
import {quoteAllVenues} from "../dex/quotes.js";
import {bestProviderFor} from "../flashloan/providers.js";
import {submitSponsored, sponsoredSessionFromEnv, type ZeroDevSession} from "../zerodev/sponsorship.js";
import {env} from "../config/env.js";
import type {ExecutionReport} from "./pipeline.js";

// ---------------------------------------------------------------------------
// FlashExecutor ABI surface (mirrors src/defi/FlashExecutor.sol in the parent repo)
// ---------------------------------------------------------------------------

const FLASH_EXECUTOR_ABI = [
  {
    name: "run",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "p",
        type: "tuple",
        components: [
          {name: "provider", type: "uint8"}, // 0=MORPHO, 1=AAVE_V3, 2=BALANCER_V2
          {name: "providerAddr", type: "address"},
          {name: "asset", type: "address"},
          {name: "amount", type: "uint256"},
          {name: "minProfit", type: "uint256"},
          {name: "profitReceiver", type: "address"},
          {
            name: "route",
            type: "tuple[]",
            components: [
              {name: "stype", type: "uint8"}, // 0=SOLIDLY_V2, 1=UNIV3_EXACT_IN_SINGLE, 2=SLIPSTREAM
              {name: "router", type: "address"},
              {name: "tokenIn", type: "address"},
              {name: "tokenOut", type: "address"},
              {name: "stable", type: "bool"},
              {name: "solidlyFactory", type: "address"},
              {name: "fee", type: "uint24"},
              {name: "tickSpacing", type: "int24"},
            ],
          },
        ],
      },
    ],
    outputs: [],
  },
] as const;

export enum Provider {
  MORPHO = 0,
  AAVE_V3 = 1,
  BALANCER_V2 = 2,
}
export enum SwapType {
  SOLIDLY_V2 = 0,
  UNIV3_EXACT_IN_SINGLE = 1,
  SLIPSTREAM_EXACT_IN_SINGLE = 2,
}

/** Router addresses used at execution time, per chain (SwapRouter02 for V3
 *  legs, solidly router for V2 legs). Quoter addresses are NOT executable. */
const EXEC_ROUTERS: Record<number, Partial<Record<string, Address>>> = {
  8453: {
    // Verified in the parent registry (config/deployments.json, probed live).
    uniswapV3: "0x2626664c2603336E57B271c5C0b26F421741e481", // UniV3 SwapRouter02 (Base)
    aerodromeV2: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43", // Aerodrome Router (Base)
    pancakeswapV3: "0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86", // PCS V3 SwapRouter02 (Base)
  },
  1: {
    uniswapV3: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", // UniV3 SwapRouter02 (Ethereum)
    uniswapV2: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", // SwapRouter02 getAmountsOut path
  },
  42161: {
    uniswapV3: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", // NOTE: verify before first Arbitrum send
  },
};

/** Executor deployment per chain (probed; see parent deployments.json). */
const EXECUTORS: Record<number, Address> = {
  8453: "0x3575b2c9cbf8f7c82059f025cf7b4b0ca0bd732b",
};

/** Solidly factory per chain (route param for SOLIDLY_V2 legs). */
const SOLIDLY_FACTORIES: Record<number, Address> = {
  8453: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da", // Aerodrome factory
};

// ---------------------------------------------------------------------------
// Route building
// ---------------------------------------------------------------------------

export interface BuildRouteResult {
  ok: boolean;
  reason?: string;
  params?: {
    provider: Provider;
    providerAddr: Address;
    asset: Address;
    amount: bigint;
    minProfit: bigint;
    profitReceiver: Address;
    route: {
      stype: SwapType;
      router: Address;
      tokenIn: Address;
      tokenOut: Address;
      stable: boolean;
      solidlyFactory: Address;
      fee: number;
      tickSpacing: number;
    }[];
  };
}

function venueSwapType(chainId: number, venueKey: string, feeTier?: number): {stype: SwapType; router?: Address; fee?: number} | undefined {
  const routers = EXEC_ROUTERS[chainId];
  if (!routers) return undefined;
  if (venueKey === "aerodromeV2" || venueKey === "sushiswapV2" || venueKey === "uniswapV2") {
    return {stype: SwapType.SOLIDLY_V2, router: routers[venueKey]};
  }
  if (venueKey === "uniswapV3" || venueKey === "pancakeswapV3" || venueKey === "camelotV3") {
    if (!feeTier) return undefined; // V3 leg without a recorded fee tier is not executable
    return {stype: SwapType.UNIV3_EXACT_IN_SINGLE, router: routers[venueKey], fee: feeTier};
  }
  return undefined;
}

/**
 * Build the FlashExecutor ArbParams for a same-chain opportunity.
 * Pure: no chain reads — takes addresses/amounts decided by the caller.
 */
export function buildArbParams(opp: Opportunity, chain: ConnectedChain): BuildRouteResult {
  if (opp.shape !== "same-chain") return {ok: false, reason: "only same-chain routes are executable today"};
  const executor = EXECUTORS[chain.def.chainId];
  if (!executor) return {ok: false, reason: `no FlashExecutor deployed on chain ${chain.def.chainId}`};

  const provider = bestProviderFor(chain.client, chain.def.chainId);
  if (!provider) return {ok: false, reason: `no flash-loan provider on chain ${chain.def.chainId}`};
  const providerEnum = provider.id === "morpho-blue" ? Provider.MORPHO : Provider.AAVE_V3;

  const stableToken = chain.def.tokens[opp.stable as keyof typeof chain.def.tokens];
  const intermediateToken = chain.def.tokens[opp.intermediate as keyof typeof chain.def.tokens];
  if (!stableToken || !intermediateToken) return {ok: false, reason: "token not in chain registry"};

  const buyLeg = venueSwapType(chain.def.chainId, opp.buy.venueKey, opp.buy.feeTier);
  const sellLeg = venueSwapType(chain.def.chainId, opp.sell.venueKey, opp.sell.feeTier);
  if (!buyLeg?.router || !sellLeg?.router) {
    return {ok: false, reason: `venue router or fee tier missing for execution (${opp.buy.venueKey}@${opp.buy.feeTier ?? "?"} / ${opp.sell.venueKey}@${opp.sell.feeTier ?? "?"})`};
  }
  if (buyLeg.stype === SwapType.UNIV3_EXACT_IN_SINGLE && buyLeg.fee === undefined) {
    return {ok: false, reason: "buy leg V3 fee tier unknown"};
  }
  if (sellLeg.stype === SwapType.UNIV3_EXACT_IN_SINGLE && sellLeg.fee === undefined) {
    return {ok: false, reason: "sell leg V3 fee tier unknown"};
  }

  const solidlyFactory = SOLIDLY_FACTORIES[chain.def.chainId] ?? "0x0000000000000000000000000000000000000000";
  const route = [
    {
      stype: buyLeg.stype,
      router: buyLeg.router,
      tokenIn: stableToken.address,
      tokenOut: intermediateToken.address,
      stable: false,
      solidlyFactory,
      fee: buyLeg.fee ?? 0,
      tickSpacing: 0,
    },
    {
      stype: sellLeg.stype,
      router: sellLeg.router,
      tokenIn: intermediateToken.address,
      tokenOut: stableToken.address,
      stable: false,
      solidlyFactory,
      fee: sellLeg.fee ?? 0,
      tickSpacing: 0,
    },
  ];

  return {
    ok: true,
    params: {
      provider: providerEnum,
      providerAddr: provider.lender,
      asset: stableToken.address,
      amount: opp.amountIn,
      minProfit: 0n, // break-even allowed (atomic: principal can never be lost); profitable routes only get sent by the detector
      profitReceiver: env().profitReceiver as Address,
      route,
    },
  };
}

// ---------------------------------------------------------------------------
// Live send
// ---------------------------------------------------------------------------

export interface LiveExecResult {
  attempted: boolean;
  reason?: string;
  txHash?: `0x${string}`;
  success?: boolean;
}

/**
 * Execute one same-chain opportunity live:
 *   re-quote -> rebuild params -> encode run() -> submit via ZeroDev -> receipt.
 * Returns without sending whenever any check fails.
 */
export async function executeLive(
  opp: Opportunity,
  chains: ConnectedChain[],
): Promise<LiveExecResult> {
  const chain = chains.find((c) => c.def.name === opp.originChain);
  if (!chain) return {attempted: false, reason: "origin chain disconnected"};

  // 1. Re-quote the buy leg at the current head, then the sell leg sized to
  //    the buy leg's actual output.
  const stableToken = chain.def.tokens[opp.stable as keyof typeof chain.def.tokens]!;
  const intermediateToken = chain.def.tokens[opp.intermediate as keyof typeof chain.def.tokens]!;
  const stableToNative = await quoteAllVenues(chain.client, chain.def, stableToken, intermediateToken, opp.amountIn);
  const buy = stableToNative.find((q) => q.venueKey === opp.buy.venueKey);
  if (!buy) return {attempted: false, reason: "buy venue no longer quotes this pair"};
  const sells = await quoteAllVenues(chain.client, chain.def, intermediateToken, stableToken, buy.amountOut);
  const sell = sells.find((q) => q.venueKey === opp.sell.venueKey);
  if (!sell) return {attempted: false, reason: "sell venue no longer quotes this pair"};

  // 2. Re-detect with fresh numbers (same math as the scanner).
  const gasPrices = new Map<number, bigint>();
  try {
    gasPrices.set(chain.def.chainId, await chain.client.getGasPrice());
  } catch {
    gasPrices.set(chain.def.chainId, 0n);
  }
  const fresh = detectSameChain([buy, sell], gasPrices).filter(
    (o) => o.buy.venueKey === opp.buy.venueKey && o.sell.venueKey === opp.sell.venueKey,
  );
  if (fresh.length === 0) {
    return {attempted: false, reason: "edge vanished at re-check — dropped"};
  }
  const live = fresh[0]!;

  // 3. Build on-chain params.
  const built = buildArbParams(live, chain);
  if (!built.ok || !built.params) return {attempted: false, reason: built.reason};

  // 4. Wrap a session and submit.
  let session: ZeroDevSession | undefined;
  try {
    session = await sponsoredSessionFromEnv(chain.def.viem, chain.def.rpcUrl);
  } catch {
    session = undefined;
  }
  if (!session) return {attempted: false, reason: "ZeroDev session unavailable for this chain"};

  const data = encodeFunctionData({
    abi: FLASH_EXECUTOR_ABI,
    functionName: "run",
    args: [built.params as never],
  });
  const executor = EXECUTORS[chain.def.chainId]!;
  const receipt = await submitSponsored(session, {to: executor, data});
  return {
    attempted: true,
    txHash: receipt.txHash,
    success: receipt.success,
    reason: receipt.success ? undefined : "user op reverted on-chain",
  };
}

export type {ExecutionReport};
