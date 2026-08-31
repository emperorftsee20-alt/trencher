import type { ChainId, ChainInfo } from '../lib/types';
import { env } from '../lib/env';

/**
 * Chain registry. The only place chain-specific constants live; adding a chain
 * means adding a row here plus, if it needs a different address shape, a branch
 * in `normalizeAddress` / `isValidAddress`.
 *
 * Slugs were verified against both aggregators before being hardcoded:
 *  - GeckoTerminal /networks -> `solana`, `base`, `robinhood`
 *  - DexScreener  pair.chainId -> `solana`, `base`, `robinhood`
 */
export const CHAINS: Record<ChainId, ChainInfo> = {
  solana: {
    id: 'solana',
    label: 'Solana',
    kind: 'svm',
    dexscreenerId: 'solana',
    geckoterminalId: 'solana',
    nativeSymbol: 'SOL',
    explorer: 'https://solscan.io',
  },
  base: {
    id: 'base',
    label: 'Base',
    kind: 'evm',
    evmChainId: 8453,
    dexscreenerId: 'base',
    geckoterminalId: 'base',
    nativeSymbol: 'ETH',
    explorer: 'https://basescan.org',
  },
  robinhood: {
    id: 'robinhood',
    label: 'Robinhood Chain',
    kind: 'evm',
    evmChainId: 4663,
    dexscreenerId: 'robinhood',
    geckoterminalId: 'robinhood',
    nativeSymbol: 'ETH',
    explorer: 'https://explorer.chain.robinhood.com',
  },
};

export function chainInfo(id: ChainId): ChainInfo {
  return CHAINS[id];
}

/** Chains the operator has switched on, in a stable order. */
export function enabledChains(): ChainInfo[] {
  return env().ENABLED_CHAINS.map((id) => CHAINS[id]);
}

export function rpcUrl(id: ChainId): string {
  const e = env();
  if (id === 'solana') return e.SOLANA_RPC_URL;
  if (id === 'base') return e.BASE_RPC_URL;
  return e.ROBINHOOD_RPC_URL;
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidAddress(chain: ChainId, address: string): boolean {
  return CHAINS[chain].kind === 'evm' ? EVM_ADDRESS.test(address) : SOLANA_ADDRESS.test(address);
}

/** EVM addresses are lowercased; Solana base58 is case-significant. */
export function normalizeAddress(chain: ChainId, address: string): string {
  const trimmed = address.trim();
  return CHAINS[chain].kind === 'evm' ? trimmed.toLowerCase() : trimmed;
}

/** Guess which chain an address belongs to — used by global search. */
export function guessChains(address: string): ChainId[] {
  const trimmed = address.trim();
  if (EVM_ADDRESS.test(trimmed)) {
    return enabledChains()
      .filter((c) => c.kind === 'evm')
      .map((c) => c.id);
  }
  if (SOLANA_ADDRESS.test(trimmed)) {
    return enabledChains()
      .filter((c) => c.kind === 'svm')
      .map((c) => c.id);
  }
  return [];
}

export function chainFromDexscreener(id: string): ChainId | undefined {
  const found = Object.values(CHAINS).find((c) => c.dexscreenerId === id);
  return found?.id;
}

export function chainFromGeckoterminal(id: string): ChainId | undefined {
  const found = Object.values(CHAINS).find((c) => c.geckoterminalId === id);
  return found?.id;
}

export function tokenExplorerUrl(chain: ChainId, address: string): string {
  const info = CHAINS[chain];
  return info.kind === 'svm'
    ? `${info.explorer}/token/${address}`
    : `${info.explorer}/token/${address}`;
}
