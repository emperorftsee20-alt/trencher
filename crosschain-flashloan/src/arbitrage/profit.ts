// Profit calculator.
//
// The one formula the whole engine is built around:
//   gross profit - flash-loan fee - DEX fees* - relay fee - gas
//   - estimated slippage = net profit
// (*DEX fees are already inside the quoted amountOut for AMM quotes — they
// are listed for completeness and accounted as zero, never double-counted.)
//
// All arithmetic is in the base (borrowed/repaid) token's units. Every cost
// component is passed in explicitly by the detector, which knows which costs
// apply to a given route shape; nothing is silently assumed.

export interface CostBreakdown {
  /** amountOut - amountIn for the round trip, pre-costs. */
  grossProfit: bigint;
  /** Flash-loan premium, e.g. 5n for 0.05%. */
  flashLoanFeeBps: bigint;
  /** DEX fees: included in quotes already; must be 0n here (guard below). */
  dexFeeBps: bigint;
  /** Relay all-in cost as bps of notional, from a live relay quote. */
  relayFeeBps: bigint;
  /** Gas cost of the execution legs, converted into base-token units. */
  gasCostBase: bigint;
  /** Estimated slippage vs quoted prices, bps of notional. */
  slippageBps: bigint;
}

export interface ProfitResult {
  netProfit: bigint;
  /** Net profit as bps of amountIn. Positive = executable edge. */
  netBps: bigint;
  /** Every component, for logging and the pre-execution re-check. */
  costs: CostBreakdown;
}

/** bps applied to a base-unit amount, integer-truncated. */
export function applyBps(amount: bigint, bps: bigint): bigint {
  return (amount * bps) / 10_000n;
}

/**
 * Compute net profit for a route. Pure: no RPC, no clock, deterministic.
 *
 * netBps is computed on amountIn so routes of different sizes compare fairly;
 * netProfit is the absolute number that must exceed zero to execute.
 */
export function calculateProfit(amountIn: bigint, amountOut: bigint, costs: CostBreakdown): ProfitResult {
  if (amountIn <= 0n) throw new Error(`amountIn must be positive, got ${amountIn}`);
  // DEX fees live inside the AMM quote; refusing a nonzero value keeps the
  // formula honest instead of double-counting.
  if (costs.dexFeeBps !== 0n) {
    throw new Error("dexFeeBps must be 0: AMM quotes already include venue fees");
  }

  const grossProfit = amountOut - amountIn;
  const flashLoanFee = applyBps(amountIn, costs.flashLoanFeeBps);
  const relayFee = applyBps(amountIn, costs.relayFeeBps);
  const slippage = applyBps(amountIn, costs.slippageBps);
  const netProfit = grossProfit - flashLoanFee - relayFee - costs.gasCostBase - slippage;
  const netBps = (netProfit * 10_000n) / amountIn;

  return {
    netProfit,
    netBps,
    costs: {...costs, grossProfit},
  };
}
