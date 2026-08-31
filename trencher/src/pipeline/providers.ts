/**
 * One place that registers every outbound integration, so the health dashboard
 * is complete on the first request rather than filling in as code paths warm up.
 *
 * Idempotent: `registerProvider` keeps existing stats when called again.
 */

import { registerProvider } from '../lib/health';
import { env } from '../lib/env';
import { enabledChains, rpcUrl } from '../chains/registry';
import { registerDexscreener } from '../dex/aggregators/dexscreener';
import { registerGeckoterminal } from '../dex/aggregators/geckoterminal';
import { registerBirdeye } from '../dex/aggregators/birdeye';
import { registerPumpfun } from '../dex/launchpads/pumpfun';
import { registerXai } from '../social/xai';
import { registerXApi } from '../social/xapi';

export const RPC_PROVIDER_PREFIX = 'rpc-';

function registerRpcs(): void {
  for (const chain of enabledChains()) {
    registerProvider({
      id: `${RPC_PROVIDER_PREFIX}${chain.id}`,
      label: `${chain.label} RPC`,
      kind: 'rpc',
      configured: rpcUrl(chain.id) !== '',
      note: 'Public endpoint unless an override is set — expect rate limits.',
    });
  }
}

/**
 * GMGN has no documented public API. It is registered so the dashboard states
 * that plainly instead of leaving a silent gap, and no request is ever made:
 * there is no endpoint contract to code against.
 */
function registerGmgn(): void {
  const configured = env().GMGN_API_BASE !== undefined;
  registerProvider({
    id: 'gmgn',
    label: 'GMGN',
    kind: 'token-discovery',
    configured,
    note: configured
      ? 'GMGN_API_BASE is set, but no documented endpoint contract exists so nothing is called.'
      : 'No documented public API. Left unconfigured on purpose.',
  });
}

let done = false;

export function registerAllProviders(): void {
  if (done) return;
  done = true;
  registerDexscreener();
  registerGeckoterminal();
  registerBirdeye();
  registerPumpfun();
  registerXai();
  registerXApi();
  registerGmgn();
  registerRpcs();
}

/** Test hook. */
export function resetRegistration(): void {
  done = false;
}
