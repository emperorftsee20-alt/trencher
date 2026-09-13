// Relay.link cross-chain client.
//
// Implements the spec's relay surface: quote, route, transaction building,
// execution, and status tracking, against the live public Relay API
// (https://api.relay.link). Shapes were probed live in the parent repo
// (bot/src/relay/relayQuote.ts, calibrated 2026-09-11) and re-verified here:
//   - POST /quote        -> all-in destination amount + fees + ETA
//   - POST /quote/bridge -> executable steps[] (calls the user wallet signs)
//   - GET  /status?requestId=... -> fill state on both sides
// The API needs no key for public quoting; RELAY_API_KEY is attached when
// present.

import type {Address} from "viem";

export const NATIVE_SENTINEL = "0x0000000000000000000000000000000000000000";

const API_BASE = "https://api.relay.link";
const QUOTE_PATH = "/quote";
const BRIDGE_PATH = "/quote/bridge";
const STATUS_PATH = "/status";

function headers(apiKey: string): Record<string, string> {
  const h: Record<string, string> = {"content-type": "application/json"};
  if (apiKey !== "") h["x-api-key"] = apiKey;
  return h;
}

export interface RelayQuoteRequest {
  originChainId: number;
  destinationChainId: number;
  amount: string; // base units of origin token
  originCurrency: Address | typeof NATIVE_SENTINEL;
  destinationCurrency: Address | typeof NATIVE_SENTINEL;
  recipient: Address;
  user: Address;
}

export interface RelayFees {
  gasUsd: number;
  relayerServiceUsd: number;
  relayerGasUsd: number;
  totalUsd: number;
}

export interface RelayRoute {
  originChainId: number;
  destinationChainId: number;
  originCurrency: string;
  destinationCurrency: string;
  amountIn: string;
  amountOut: string; // all-in destination amount, base units
  fees: RelayFees;
  etaSeconds: number | undefined;
  totalImpactPct: number; // e.g. -0.02 = -2%? no: percent, -0.02 = -0.02%
}

export interface RelayStep {
  id?: string;
  kind?: string;
  /** Transaction-ish shape for wallet submission. */
  tx?: {to?: string; data?: string; value?: string; chainId?: number};
}

export interface RelayExecution {
  steps: RelayStep[];
  /** Populated once a step lands on chain (requestId tracks the fill). */
  requestId?: string;
  originChainId: number;
  destinationChainId: number;
}

export interface RelayStatus {
  status: "pending" | "waiting" | "success" | "refunded" | "error";
  filledTxHash?: string;
  refundedTxHash?: string;
}

async function post<T>(path: string, body: unknown, apiKey: string, timeoutMs = 20_000): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(API_BASE + path, {
      method: "POST",
      headers: headers(apiKey),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`relay ${path} HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

/** All-in quote: what lands on the destination chain after every relay fee. */
export async function relayQuote(req: RelayQuoteRequest, apiKey = ""): Promise<RelayRoute> {
  const j = await post<{
    details: {
      currencyIn: {amount: string; amountUsd?: string};
      currencyOut: {amount: string; amountFormatted?: string; amountUsd?: string};
      totalImpact?: {usd?: string; percent?: string};
    };
    fees: {gas?: {amountUsd?: string}; relayerGas?: {amountUsd?: string}; relayerService?: {amountUsd?: string}};
    timeEstimate?: number;
  }>(QUOTE_PATH, {...req, tradeType: "EXACT_INPUT"}, apiKey);

  const out = j.details?.currencyOut;
  if (!out?.amount) throw new Error("relay quote: missing currencyOut.amount");
  return {
    originChainId: req.originChainId,
    destinationChainId: req.destinationChainId,
    originCurrency: req.originCurrency,
    destinationCurrency: req.destinationCurrency,
    amountIn: req.amount,
    amountOut: out.amount,
    fees: {
      gasUsd: Number(j.fees?.gas?.amountUsd ?? 0),
      relayerServiceUsd: Number(j.fees?.relayerService?.amountUsd ?? 0),
      relayerGasUsd: Number(j.fees?.relayerGas?.amountUsd ?? 0),
      totalUsd: Number(j.details?.totalImpact?.usd ?? 0),
    },
    etaSeconds: j.timeEstimate,
    totalImpactPct: Number(j.details?.totalImpact?.percent ?? 0),
  };
}

/** Build executable steps for a bridge route (unsigned; caller submits). */
export async function relayBuild(req: RelayQuoteRequest, apiKey = ""): Promise<RelayExecution> {
  const j = await post<{steps?: RelayStep[]}>(BRIDGE_PATH, {...req, tradeType: "EXACT_INPUT"}, apiKey);
  if (!j.steps?.length) throw new Error("relay bridge: no steps returned");
  return {steps: j.steps, originChainId: req.originChainId, destinationChainId: req.destinationChainId};
}

/** Track a fill after submission. */
export async function relayStatus(requestId: string, apiKey = ""): Promise<RelayStatus> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(`${API_BASE}${STATUS_PATH}?requestId=${encodeURIComponent(requestId)}`, {
      headers: headers(apiKey),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`relay status HTTP ${res.status}`);
    const j = (await res.json()) as {
      status?: string;
      originTxHashes?: string[];
      destinationTxHashes?: string[];
    };
    const s = (j.status ?? "pending") as RelayStatus["status"];
    return {
      status: s,
      filledTxHash: j.destinationTxHashes?.[0],
      refundedTxHash: j.originTxHashes?.[0],
    };
  } finally {
    clearTimeout(t);
  }
}

/** Poll until the fill resolves; resolves on success/refund/error. */
export async function relayAwaitSettled(
  requestId: string,
  apiKey = "",
  pollMs = 5_000,
  maxMs = 600_000,
): Promise<RelayStatus> {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const s = await relayStatus(requestId, apiKey).catch(() => ({status: "pending" as const}));
    if (s.status === "success" || s.status === "refunded" || s.status === "error") return s;
    if (Date.now() > deadline) return {status: "error"};
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** Lightweight impact probe used by the detector: all-in cost in bps. */
export interface RelayImpact {
  impactBps: bigint; // positive number, cost of the relay
  etaSeconds: number | undefined;
}

export async function quoteRelayImpactBps(params: {
  originChainId: number;
  destinationChainId: number;
  amountIn: string;
  tokenAddress: `0x${string}`;
}): Promise<RelayImpact> {
  const q = await relayQuote({
    originChainId: params.originChainId,
    destinationChainId: params.destinationChainId,
    amount: params.amountIn,
    originCurrency: params.tokenAddress,
    destinationCurrency: params.tokenAddress,
    recipient: "0x0000000000000000000000000000000000000001", // shaping only
    user: "0x0000000000000000000000000000000000000001",
  });
  const inAmt = BigInt(params.amountIn);
  if (inAmt === 0n) return {impactBps: 0n, etaSeconds: q.etaSeconds};
  const impactBps = ((inAmt - BigInt(q.amountOut)) * 10_000n) / inAmt;
  return {impactBps: impactBps < 0n ? 0n : impactBps, etaSeconds: q.etaSeconds};
}
