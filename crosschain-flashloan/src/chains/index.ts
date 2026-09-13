// Chain registry + connection factory. The single place that decides which
// chains are live: a chain with an RPC URL in env gets a PublicClient; a
// chain without one (or with all capabilities off) is reported as skipped so
// `npm run scan` never silently pretends to cover it.

import {createPublicClient, http, type PublicClient} from "viem";
import {env} from "../config/env.js";
import type {ChainDef, ChainName, ConnectedChain} from "./types.js";
import {ethereum} from "./ethereum.js";
import {base} from "./base.js";
import {arbitrum} from "./arbitrum.js";
import {lisk} from "./lisk.js";
import {robinhood} from "./robinhood.js";
import {bsc} from "./bsc.js";
import {core} from "./core.js";

export const ALL_CHAINS: Record<ChainName, ChainDef> = {ethereum, base, arbitrum, lisk, robinhood, bsc, core};

/** Env key -> chain, mirroring .env.example. */
const RPC_ENV_KEYS: Record<ChainName, string> = {
  ethereum: "ETHEREUM_RPC_URL",
  base: "BASE_RPC_URL",
  arbitrum: "ARBITRUM_RPC_URL",
  lisk: "LISK_RPC_URL",
  robinhood: "ROBINHOOD_RPC_URL",
  bsc: "BSC_RPC_URL",
  core: "CORE_RPC_URL",
};

/** Extra env aliases carried over from the parent repo (e.g. ROBINHOOD_URL). */
const RPC_ENV_ALIASES: Partial<Record<ChainName, string>> = {robinhood: "ROBINHOOD_URL"};

function rpcUrlFor(name: ChainName): string {
  const e = env();
  const alias = RPC_ENV_ALIASES[name];
  if (alias && e[`${name}RpcUrl`] === "" && process.env[alias]) {
    return String(process.env[alias]).trim();
  }
  return e[`${name}RpcUrl`];
}

export interface ChainSelection {
  connected: ConnectedChain[];
  /** Chains with no RPC or no usable capability — reported, never silently dropped. */
  skipped: {name: ChainName; reason: string}[];
}

/** Connect every chain that has both an RPC URL and at least one usable capability. */
export function connectChains(filter?: ChainName[]): ChainSelection {
  const names = (Object.keys(ALL_CHAINS) as ChainName[]).filter((n) => !filter || filter.includes(n));
  const connected: ConnectedChain[] = [];
  const skipped: {name: ChainName; reason: string}[] = [];

  for (const name of names) {
    const def = ALL_CHAINS[name];
    const rpcUrl = rpcUrlFor(name);
    if (rpcUrl === "") {
      skipped.push({name, reason: `no RPC URL (${RPC_ENV_KEYS[name]} unset)`});
      continue;
    }
    if (!def.capabilities.dexQuotes) {
      skipped.push({name, reason: "no usable DEX surface (capability-honest adapter)"});
      continue;
    }
    const client: PublicClient = createPublicClient({
      chain: def.viem,
      transport: http(rpcUrl, {batch: true}),
    });
    connected.push({def: {...def, rpcUrl}, client});
  }
  return {connected, skipped};
}

/** One connected chain by name, or undefined (caller decides how loud to fail). */
export function connectOne(name: ChainName): ConnectedChain | undefined {
  return connectChains([name]).connected[0];
}
