// Execution pipeline: scanner -> detector -> calculator -> flash loan ->
// DEX arbitrage -> repay -> relay settlement -> ZeroDev sponsored execution
// -> profit receiver.
//
// Safety invariants (inherited from the parent project):
//   - PRIVATE_KEY unset  =>  read-only, nothing is ever signed or sent.
//   - AUTO_EXECUTE=false =>  opportunities are logged, never executed.
//   - Every opportunity is re-checked (re-quoted + re-calculated) immediately
//     before execution; if the edge is gone, the route is dropped.

import type {ConnectedChain} from "../chains/types.js";
import type {Opportunity} from "../arbitrage/detect.js";
import {env, signingEnabled} from "../config/env.js";

export interface ExecutionPlan {
  opportunity: Opportunity;
  steps: PlannedStep[];
}

export interface PlannedStep {
  kind:
    | "flashloan-borrow"
    | "dex-buy"
    | "dex-sell"
    | "flashloan-repay"
    | "relay-bridge"
    | "relay-settle"
    | "profit-sweep";
  description: string;
  /** Fully-formed call, when the step is on-chain. */
  call?: {to: `0x${string}`; data: `0x${string}`; value?: bigint};
  /** Relay request id, when the step is a cross-chain fill. */
  relayRequestId?: string;
}

export interface ExecutionReport {
  plan: ExecutionPlan;
  executed: boolean;
  reason: string;
  steps?: {kind: string; success: boolean; detail: string}[];
}

/** True when this run may send anything at all. */
export function executionArmed(): boolean {
  return signingEnabled() && env().autoExecute;
}

/**
 * Plan execution for a detected opportunity. Pure: assembles the step list
 * and calldata without touching the chain, so it can be logged and audited
 * before anything signs.
 */
export function planExecution(
  opportunity: Opportunity,
  chains: ConnectedChain[],
): ExecutionPlan {
  const steps: PlannedStep[] = [];
  const origin = chains.find((c) => c.def.name === opportunity.originChain);
  const destination = chains.find((c) => c.def.name === opportunity.destinationChain);

  if (opportunity.shape === "same-chain" && origin) {
    steps.push(
      {
        kind: "flashloan-borrow",
        description: `flash-loan ${opportunity.stable} on ${opportunity.originChain} (provider selected at execution time)`,
      },
      {
        kind: "dex-buy",
        description: `buy ${opportunity.intermediate} on ${opportunity.buy.venueKey} @ ${opportunity.originChain}`,
      },
      {
        kind: "dex-sell",
        description: `sell ${opportunity.intermediate} on ${opportunity.sell.venueKey} @ ${opportunity.destinationChain}`,
      },
      {kind: "flashloan-repay", description: `repay flash loan + premium`},
      {
        kind: "profit-sweep",
        description: `sweep net profit to ${env().profitReceiver || "<PROFIT_RECEIVER unset>"}`,
      },
    );
  } else if (destination && origin) {
    steps.push(
      {
        kind: "flashloan-borrow",
        description: `flash-loan ${opportunity.stable} on ${opportunity.originChain} if a provider exists`,
      },
      {
        kind: "dex-buy",
        description: `buy ${opportunity.intermediate} on ${opportunity.buy.venueKey} @ ${opportunity.originChain}`,
      },
      {
        kind: "relay-bridge",
        description: `relay ${opportunity.intermediate} ${opportunity.originChain}->${opportunity.destinationChain} (Relay.link, ETA from live quote)`,
      },
      {
        kind: "relay-settle",
        description: `await settlement fill on ${opportunity.destinationChain}`,
      },
      {
        kind: "dex-sell",
        description: `sell ${opportunity.intermediate} on ${opportunity.sell.venueKey} @ ${opportunity.destinationChain}`,
      },
      {kind: "flashloan-repay", description: "repay flash loan + premium on origin chain"},
      {
        kind: "profit-sweep",
        description: `sweep net profit to ${env().profitReceiver || "<PROFIT_RECEIVER unset>"}`,
      },
    );
  } else {
    steps.push({
      kind: "profit-sweep",
      description: "chain disconnected at plan time; plan is informational only",
    });
  }

  return {opportunity, steps};
}

/**
 * Gate every execution attempt. Returns a refusal reason, or undefined when
 * the route may proceed to the pre-execution re-check.
 */
export function executionGate(): string | undefined {
  if (!signingEnabled()) return "PRIVATE_KEY unset — read-only mode";
  if (!env().autoExecute) return "AUTO_EXECUTE=false — detection only";
  if (env().profitReceiver === "") return "PROFIT_RECEIVER unset";
  return undefined;
}
