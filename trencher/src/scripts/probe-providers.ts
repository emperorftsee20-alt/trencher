/**
 * `npm run probe:providers`
 *
 * Hits every configured integration exactly once and prints what actually
 * answered. This is the honest answer to "is it working?" — no key means
 * NOT_CONFIGURED, a key that fails means OFFLINE with the provider's own error.
 */

import { allProviders, isConfigured } from '../lib/health';
import { registerAllProviders } from '../pipeline/providers';
import { enabledChains, rpcUrl } from '../chains/registry';
import { rpcCall } from '../lib/http';
import { dsSearch } from '../dex/aggregators/dexscreener';
import { gtDexes } from '../dex/aggregators/geckoterminal';
import { pumpfunFeed, PUMPFUN } from '../dex/launchpads/pumpfun';
import { birdeyeTraders, BIRDEYE } from '../dex/aggregators/birdeye';
import { discoverTrends, XAI } from '../social/xai';
import { xMeasureTrend, X_SEARCH } from '../social/xapi';

const WSOL = 'So11111111111111111111111111111111111111112';

interface ProbeResult {
  id: string;
  detail: string;
}

async function probe(): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];

  const ds = await dsSearch('pepe');
  out.push({ id: 'dexscreener', detail: `${ds.length} pairs on enabled chains` });

  const gt = await gtDexes('solana');
  out.push({ id: 'geckoterminal', detail: `${gt.length} Solana DEXes listed` });

  for (const chain of enabledChains()) {
    const method = chain.kind === 'evm' ? 'eth_chainId' : 'getVersion';
    const res = await rpcCall<unknown>({
      provider: `rpc-${chain.id}`,
      url: rpcUrl(chain.id),
      method,
      params: [],
      retries: 0,
    });
    out.push({
      id: `rpc-${chain.id}`,
      detail: res.ok ? `${method} -> ${JSON.stringify(res.data).slice(0, 40)}` : res.error,
    });
  }

  if (isConfigured(PUMPFUN)) {
    const rows = await pumpfunFeed('new');
    out.push({ id: PUMPFUN, detail: `${rows.length} new launches` });
  }

  if (isConfigured(BIRDEYE)) {
    const depth = await birdeyeTraders(WSOL);
    out.push({
      id: BIRDEYE,
      detail: depth ? `wSOL unique wallets 24h: ${depth.uniqueWallets24h ?? 'n/a'}` : 'no data',
    });
  }

  if (isConfigured(X_SEARCH)) {
    const m = await xMeasureTrend({ phrase: 'gm', aliases: ['good morning'] });
    out.push({
      id: X_SEARCH,
      detail: m ? `${m.posts} posts / ${m.uniqueAuthors} authors (${m.source})` : 'no measurement',
    });
  }

  if (isConfigured(XAI)) {
    const trends = await discoverTrends({ limit: 3 });
    out.push({
      id: XAI,
      detail:
        trends.length > 0
          ? `${trends.length} candidates: ${trends.map((t) => t.phrase).join(', ')}`
          : 'no candidates returned',
    });
  }

  return out;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text.slice(0, width) : text + ' '.repeat(width - text.length);
}

async function main(): Promise<void> {
  registerAllProviders();
  const details = new Map((await probe()).map((r) => [r.id, r.detail] as const));

  const rows = allProviders();
  const lines = [
    `${pad('PROVIDER', 22)}${pad('KIND', 17)}${pad('STATUS', 16)}DETAIL`,
    '-'.repeat(110),
  ];
  for (const p of rows) {
    const detail =
      p.status === 'NOT_CONFIGURED'
        ? (p.note ?? 'not configured')
        : (details.get(p.id) ?? p.lastError ?? 'not probed');
    lines.push(`${pad(p.id, 22)}${pad(p.kind, 17)}${pad(p.status, 16)}${detail.slice(0, 70)}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);

  const broken = rows.filter((p) => p.status === 'OFFLINE');
  if (broken.length > 0) {
    process.stdout.write(`\n${broken.length} provider(s) offline.\n`);
    process.exit(2);
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(1);
});
