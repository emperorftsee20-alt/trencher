// Flash-loan provider abstraction.
//
// The interface the spec asks for, extended with the two operations an
// arb engine actually needs: `fee` (pre-trade cost math) and `buildCallback`
// (assemble the calldata an executor contract receives inside the lender's
// flash callback). borrow/repay are not standalone actions on-chain — they
// are the callback's prologue/epilogue — so the interface models them as
// calldata builders while keeping the names.

import type {Address} from "viem";

/** What a lender can do, per chain, per token. */
export interface FlashLoanProvider {
  /** Provider id, e.g. "morpho-blue", "aave-v3". */
  readonly id: string;
  /** Chain this provider lives on. */
  readonly chainId: number;
  /** The lender contract (Pool for Aave, Morpho for Blue). */
  readonly lender: Address;
  /** Premium in basis points of the borrowed amount. */
  feeBps(token: Address): Promise<bigint>;
  /** Max borrowable for a token right now (liquidity-limited). */
  maxAvailable(token: Address): Promise<bigint>;
  /**
   * Build the entry calldata: the call that initiates the flash loan and
   * lands in the executor's callback. `callbackData` is forwarded untouched.
   */
  borrow(params: {
    token: Address;
    amount: bigint;
    callbackTarget: Address;
    callbackData: `0x${string}`;
  }): Promise<{to: Address; data: `0x${string}`}>;
  /**
   * Build the repay step appended inside the callback (usually just the
   * ERC-20 transfer back; Aave pulls it itself and this returns empty).
   */
  repay(params: {token: Address; amount: bigint; premiumBps: bigint}): Promise<{to: Address; data: `0x${string}` | null}>;
}
