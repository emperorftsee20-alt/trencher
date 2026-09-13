// Environment loading + typed access. Fail-loud on missing critical values,
// but keep every value optional at the type level: the engine must run in
// read-only mode with zero credentials (no PRIVATE_KEY, no ZeroDev project).

import "dotenv/config";

function raw(key: string): string {
  const v = process.env[key];
  return typeof v === "string" ? v.trim() : "";
}

export interface Env {
  ethereumRpcUrl: string;
  baseRpcUrl: string;
  arbitrumRpcUrl: string;
  liskRpcUrl: string;
  robinhoodRpcUrl: string;
  bscRpcUrl: string;
  coreRpcUrl: string;

  zeroDevProjectId: string;
  zeroDevApiKey: string;
  zeroDevPaymasterUrl: string;

  relayApiKey: string;

  privateKey: string;
  profitReceiver: string;

  maxSlippageBps: number;
  scanIntervalMs: number;
  autoExecute: boolean;
}

function num(key: string, fallback: number): number {
  const v = raw(key);
  if (v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  cached = {
    ethereumRpcUrl: raw("ETHEREUM_RPC_URL"),
    baseRpcUrl: raw("BASE_RPC_URL"),
    arbitrumRpcUrl: raw("ARBITRUM_RPC_URL"),
    liskRpcUrl: raw("LISK_RPC_URL"),
    robinhoodRpcUrl: raw("ROBINHOOD_RPC_URL"),
    bscRpcUrl: raw("BSC_RPC_URL"),
    coreRpcUrl: raw("CORE_RPC_URL"),

    zeroDevProjectId: raw("ZERODEV_PROJECT_ID"),
    zeroDevApiKey: raw("ZERODEV_API_KEY"),
    zeroDevPaymasterUrl: raw("ZERODEV_PAYMASTER_URL"),

    relayApiKey: raw("RELAY_API_KEY"),

    privateKey: raw("PRIVATE_KEY"),
    profitReceiver: raw("PROFIT_RECEIVER"),

    maxSlippageBps: num("MAX_SLIPPAGE_BPS", 50),
    scanIntervalMs: num("SCAN_INTERVAL_MS", 1000),
    autoExecute: raw("AUTO_EXECUTE") === "true",
  };
  return cached;
}

/** True when a signer is armed. Everything that sends must check this first. */
export function signingEnabled(): boolean {
  return env().privateKey !== "";
}

/** Test hook: drop the cache so process.env mutations take effect. */
export function resetEnvCache(): void {
  cached = undefined;
}
