// CORE chain adapter (chainId 1116).
//
// CORE (coredao.org) is a real EVM chain with live DeFi (camelot-class
// DEXes); unlike BSV it could host real venues. However: it is not probed
// from this project yet, no RPC endpoint is configured in the environment,
// and Relay.link/ZeroDev support is unverified. It is registered with
// capabilities conservatively false until a live probe is run
// (npm run scan will report it as skipped-pending-probe).

import {defineChain} from "viem";
import type {ChainDef} from "./types.js";

export const coreViem = defineChain({
  id: 1116,
  name: "Core Blockchain",
  nativeCurrency: {name: "Core", symbol: "CORE", decimals: 18},
  rpcUrls: {default: {http: []}},
});

export const core: ChainDef = {
  name: "core",
  chainId: 1116,
  viem: coreViem,
  rpcUrl: "",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  tokens: {},
  volatileTokens: [], // none live-verified on this chain yet
  venues: [],
  capabilities: {dexQuotes: false, flashLoans: false, relay: false, zeroDev: false},
};
