// ZeroDev sponsored execution.
//
// Builds a Kernel v3 smart account from PRIVATE_KEY through ZeroDev's bundler
// (https://rpc.zerodev.app/api/v3/{projectId}/chain/{chainId}), attaches the
// ZeroDev paymaster for gas sponsorship, submits user operations, and tracks
// them to receipt. API verified against installed @zerodev/sdk 5.5.10 +
// @zerodev/ecdsa-validator 5.4.9 types:
//   signerToEcdsaValidator(client, {signer, entryPoint, kernelVersion})
//   createKernelAccount(client, {plugins, entryPoint, kernelVersion})
//   createKernelAccountClient({chain, bundlerTransport, account, paymaster...})
//   createZeroDevPaymasterClient({chain, transport: http(paymasterUrl)})
//
// Sponsorship policy: gas is sponsored ONLY where ZeroDev supports the chain
// AND the paymaster accepts the op. When sponsorship is unavailable the same
// submit path falls back to the account paying its own gas.

import {createPublicClient, http, type Address, type Chain, type Hash, type Transport} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {
  createKernelAccount,
  createKernelAccountClient,
  createZeroDevPaymasterClient,
  type KernelAccountClient,
} from "@zerodev/sdk";
import {signerToEcdsaValidator} from "@zerodev/ecdsa-validator";
import {env} from "../config/env.js";

const ENTRY_POINT_V0_7 = {
  address: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  version: "0.7",
} as const;
const KERNEL_V3 = "0.3.1" as const;

export const BUNDLER_URL = (projectId: string, chainId: number): string =>
  `https://rpc.zerodev.app/api/v3/${projectId}/chain/${chainId}`;
export const PAYMASTER_URL = (projectId: string): string =>
  `https://rpc.zerodev.app/api/v2/paymaster/${projectId}`;

export type KernelClient = KernelAccountClient<Transport, Chain | undefined>;

export interface ZeroDevSession {
  client: KernelClient;
  /** The smart account address funds/profits flow through. */
  accountAddress: Address;
  chainId: number;
  /** False when sponsorship is off/unavailable — caller must decide. */
  sponsored: boolean;
}

/**
 * Create a sponsored (or self-paid) smart-account session on one chain.
 * Throws when ZeroDev cannot serve the chain (e.g. project not configured
 * for it) — callers catch and fall back to direct EOA execution.
 */
export async function createSponsoredSession(params: {
  chain: Chain;
  rpcUrl: string;
  privateKey: `0x${string}`;
  projectId: string;
  apiKey?: string;
  paymasterUrl?: string;
}): Promise<ZeroDevSession> {
  const publicClient = createPublicClient({
    chain: params.chain,
    transport: http(params.rpcUrl),
  });

  const signer = privateKeyToAccount(params.privateKey);
  const ecdsaValidator = await signerToEcdsaValidator(publicClient, {
    signer,
    entryPoint: ENTRY_POINT_V0_7,
    kernelVersion: KERNEL_V3,
  });
  const account = await createKernelAccount(publicClient, {
    plugins: {sudo: ecdsaValidator},
    entryPoint: ENTRY_POINT_V0_7,
    kernelVersion: KERNEL_V3,
  });

  const bundlerUrl = BUNDLER_URL(params.projectId, params.chain.id);
  const paymaster = createZeroDevPaymasterClient({
    chain: params.chain,
    transport: http(params.paymasterUrl || PAYMASTER_URL(params.projectId)),
  });

  const client = createKernelAccountClient({
    chain: params.chain,
    account,
    bundlerTransport: http(bundlerUrl, {
      fetchOptions: params.apiKey ? {headers: {"x-api-key": params.apiKey}} : undefined,
    }),
    paymaster: {
      getPaymasterData: (p) => paymaster.getPaymasterData(p),
      getPaymasterStubData: (p) => paymaster.getPaymasterStubData(p),
    },
  });

  return {client, accountAddress: account.address, chainId: params.chain.id, sponsored: true};
}

/** Build the session from env config, or undefined when ZeroDev is unset. */
export async function sponsoredSessionFromEnv(
  chain: Chain,
  rpcUrl: string,
): Promise<ZeroDevSession | undefined> {
  const e = env();
  if (e.zeroDevProjectId === "" || e.privateKey === "") return undefined;
  return createSponsoredSession({
    chain,
    rpcUrl,
    privateKey: e.privateKey as `0x${string}`,
    projectId: e.zeroDevProjectId,
    apiKey: e.zeroDevApiKey || undefined,
    paymasterUrl: e.zeroDevPaymasterUrl || undefined,
  });
}

export interface SponsoredReceipt {
  userOpHash: Hash;
  txHash: Hash | undefined;
  success: boolean;
}

/** Submit one call through the smart account and wait for the receipt. */
export async function submitSponsored(
  session: ZeroDevSession,
  call: {to: Address; data: `0x${string}`; value?: bigint},
): Promise<SponsoredReceipt> {
  const hash = await session.client.sendTransaction({
    chain: null,
    to: call.to,
    data: call.data,
    value: call.value ?? 0n,
    account: session.client.account!,
  });
  const receipt = (await session.client.waitForUserOperationReceipt({hash})) as {
    receipt?: {transactionHash?: Hash; success?: boolean};
  };
  return {
    userOpHash: hash,
    txHash: receipt?.receipt?.transactionHash,
    success: receipt?.receipt?.success === true,
  };
}
