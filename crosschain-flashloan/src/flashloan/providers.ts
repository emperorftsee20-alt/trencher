// Concrete flash-loan providers.
//
// Selection policy (measured by the parent project on 2026-09-09):
//   - Morpho Blue where deployed: 0 bps premium, FlashLoan contract at
//     0xb023D6E3ec559f1d9f6df0983f7549e5Ec8fBb57 (same address on Ethereum
//     and Base).
//   - Aave V3 elsewhere (Arbitrum): 0.05% premium, Pool at the canonical
//     per-chain address.
//   - BSC / Robinhood / CORE: no provider deployed that we could verify —
//     no provider returned, and the engine never pretends otherwise.

import type {PublicClient} from "viem";
import {encodeFunctionData, type Address} from "viem";
import type {FlashLoanProvider} from "./provider.js";

const ERC20_ABI = [
  {name: "balanceOf", type: "function", stateMutability: "view", inputs: [{name: "", type: "address"}], outputs: [{name: "", type: "uint256"}]},
] as const;

const MORPHO_FLASH_ABI = [
  {
    name: "flashLoan",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {name: "recipient", type: "address"},
      {name: "asset", type: "address"},
      {name: "amount", type: "uint256"},
      {name: "data", type: "bytes"},
    ],
    outputs: [],
  },
] as const;

const AAVE_POOL_ABI = [
  {
    name: "flashLoanSimple",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {name: "receiverAddress", type: "address"},
      {name: "asset", type: "address"},
      {name: "amount", type: "uint256"},
      {name: "params", type: "bytes"},
      {name: "referralCode", type: "uint16"},
    ],
    outputs: [],
  },
] as const;

const AAVE_FLASH_LOAN_PREMIUM_BPS = 5n; // 0.05%

/** Morpho Blue — 0 bps. On Base the borrower calls the Blue singleton
 *  directly; the 0xb023… FlashLoan wrapper is an Ethereum-only deployment. */
const MORPHO_LENDERS: Record<number, Address> = {
  8453: "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb", // Morpho Blue singleton (Base)
  1: "0xb023D6E3ec559f1d9f6df0983f7549e5Ec8fBb57", // FlashLoan wrapper (Ethereum)
};

export function morphoBlue(client: PublicClient, chainId: number): FlashLoanProvider {
  const lender: Address = MORPHO_LENDERS[chainId] ?? MORPHO_LENDERS[1]!;
  return {
    id: "morpho-blue",
    chainId,
    lender,
    async feeBps(): Promise<bigint> {
      return 0n;
    },
    async maxAvailable(token: Address): Promise<bigint> {
      return client.readContract({
        address: lender,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [token],
      }) as Promise<bigint>;
    },
    async borrow({token, amount, callbackTarget, callbackData}): Promise<{to: Address; data: `0x${string}`}> {
      return {
        to: lender,
        data: encodeFunctionData({
          abi: MORPHO_FLASH_ABI,
          functionName: "flashLoan",
          args: [callbackTarget, token, amount, callbackData],
        }),
      };
    },
    async repay({token, amount}): Promise<{to: Address; data: `0x${string}` | null}> {
      // Morpho's FlashLoan pulls the repayment itself in the same call;
      // the executor just needs the funds. No extra calldata.
      void token;
      void amount;
      return {to: lender, data: null};
    },
  };
}

/** Aave V3 Pool — 0.05%. Canonical Pool addresses per chain. */
const AAVE_POOLS: Record<number, Address> = {
  1: "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2", // Ethereum
  42161: "0x794a61358D6845594F94dc1DB02A252b5b4814aD", // Arbitrum
  8453: "0xA238Dd80C259a72e81d7e4664a98015931998eD4", // Base (also has Morpho, preferred)
};

export function aaveV3(client: PublicClient, chainId: number): FlashLoanProvider | undefined {
  const lender = AAVE_POOLS[chainId];
  if (!lender) return undefined;
  return {
    id: "aave-v3",
    chainId,
    lender,
    async feeBps(): Promise<bigint> {
      return AAVE_FLASH_LOAN_PREMIUM_BPS;
    },
    async maxAvailable(token: Address): Promise<bigint> {
      return client.readContract({
        address: lender,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [token],
      }) as Promise<bigint>;
    },
    async borrow({token, amount, callbackTarget, callbackData}): Promise<{to: Address; data: `0x${string}`}> {
      return {
        to: lender,
        data: encodeFunctionData({
          abi: AAVE_POOL_ABI,
          functionName: "flashLoanSimple",
          args: [callbackTarget, token, amount, callbackData, 0],
        }),
      };
    },
    async repay(): Promise<{to: Address; data: `0x${string}` | null}> {
      // Aave pulls repayment inside flashLoanSimple; nothing to append.
      return {to: lender, data: null};
    },
  };
}

/**
 * Best provider for a chain: Morpho Blue (0 bps) where deployed, then Aave.
 * Returns undefined when the chain has no verified flash-loan protocol —
 * the planner must then use owned capital or skip the route.
 */
export function bestProviderFor(client: PublicClient, chainId: number): FlashLoanProvider | undefined {
  if (chainId === 1 || chainId === 8453) return morphoBlue(client, chainId);
  return aaveV3(client, chainId);
}
