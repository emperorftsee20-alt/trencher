/**
 * Matched tokens and their risk read-out.
 *
 * Entity resolution is a guess, so the confidence and the reasons behind it are
 * shown on the row rather than hidden: a 0.62 name match on a $3k pool is a very
 * different object from a 0.95 ticker match on a $200k pool. The risk report can
 * never say "safe" — the best it says is which checks were not run.
 */

import type { RiskReport, TokenMatch } from '@/lib/types';
import { chainInfo, tokenExplorerUrl } from '@/chains/registry';
import { formatAge, formatCount, formatUsd, shortAddress } from '@/lib/util';
import { Badge, Empty, type Tone } from './ui';

const RISK_TONE: Record<RiskReport['overall'], Tone> = {
  LOW: 'ok',
  MEDIUM: 'warn',
  HIGH: 'danger',
  UNKNOWN: 'muted',
};

export function TokenPanel({ tokens, risks }: { tokens: TokenMatch[]; risks: RiskReport[] }) {
  if (tokens.length === 0) {
    return <Empty>No token on any tracked chain matches this phrase yet.</Empty>;
  }

  return (
    <ul className="divide-y divide-line">
      {tokens.map((match) => {
        const risk = risks.find(
          (r) => r.chain === match.token.chain && r.address === match.token.address,
        );
        return (
          <li key={`${match.token.chain}:${match.token.address}`} className="px-3 py-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <a
                href={tokenExplorerUrl(match.token.chain, match.token.address)}
                target="_blank"
                rel="noreferrer noopener"
                className="text-text hover:text-accent"
              >
                {match.token.symbol}
              </a>
              <span className="text-dim">{match.token.name}</span>
              <Badge tone="muted">{chainInfo(match.token.chain).label}</Badge>
              <Badge
                tone={match.confidence >= 0.85 ? 'ok' : match.confidence >= 0.65 ? 'warn' : 'danger'}
                title="Entity-resolution confidence that this token is the phrase"
              >
                match {match.confidence.toFixed(2)}
              </Badge>
              {risk && (
                <Badge tone={RISK_TONE[risk.overall]} title="Worst observed risk signal">
                  risk {risk.overall}
                </Badge>
              )}
              <span className="ml-auto text-dim">{shortAddress(match.token.address)}</span>
            </div>

            <dl className="tabular mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 sm:grid-cols-4">
              <div>
                <dt className="inline text-dim">liquidity </dt>
                <dd className="inline text-muted">{formatUsd(match.totalLiquidityUsd)}</dd>
              </div>
              <div>
                <dt className="inline text-dim">vol 1h </dt>
                <dd className="inline text-muted">{formatUsd(match.totalVolume1h)}</dd>
              </div>
              <div>
                <dt className="inline text-dim">vol 24h </dt>
                <dd className="inline text-muted">{formatUsd(match.totalVolume24h)}</dd>
              </div>
              <div>
                <dt className="inline text-dim">trades 1h </dt>
                <dd className="inline text-muted">
                  {formatCount(match.buys1h)} buy / {formatCount(match.sells1h)} sell
                </dd>
              </div>
              <div>
                <dt className="inline text-dim">venues </dt>
                <dd className="inline text-muted">{match.dexCount}</dd>
              </div>
              <div>
                <dt className="inline text-dim">age </dt>
                <dd className="inline text-muted">{formatAge(match.ageMs)}</dd>
              </div>
            </dl>

            {match.reasons.length > 0 && (
              <p className="mt-1 text-dim">why matched: {match.reasons.join('; ')}</p>
            )}

            {risk && (
              <ul className="mt-2 flex flex-col gap-0.5">
                {risk.signals.map((signal) => (
                  <li key={signal.key} className="flex gap-2">
                    <Badge tone={RISK_TONE[signal.level]}>{signal.level}</Badge>
                    <span className="text-muted">{signal.label}:</span>
                    <span className="min-w-0 text-dim">{signal.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
