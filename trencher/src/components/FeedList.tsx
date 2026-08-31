/**
 * Transition feed. Only state changes are written here — "still trending" is not
 * an event — so a quiet feed genuinely means nothing moved.
 */

import Link from 'next/link';
import type { FeedEvent } from '@/lib/types';
import { Ago, Badge, Empty, type Tone } from './ui';

const SEVERITY_TONE: Record<FeedEvent['severity'], Tone> = {
  info: 'muted',
  notable: 'accent',
  alert: 'danger',
};

const KIND_LABEL: Record<FeedEvent['kind'], string> = {
  trend_detected: 'detected',
  trend_accelerating: 'accelerating',
  community_spread: 'spread',
  crypto_awareness: 'crypto',
  token_detected: 'token',
  liquidity: 'liquidity',
  saturated: 'saturated',
  provider: 'provider',
};

export function FeedList({ events, limit = 40 }: { events: FeedEvent[]; limit?: number }) {
  if (events.length === 0) return <Empty>No transitions recorded yet.</Empty>;
  const newestFirst = [...events].reverse().slice(0, limit);

  return (
    <ul className="divide-y divide-line">
      {newestFirst.map((event) => (
        <li key={event.id} className="row-hover flex items-baseline gap-2 px-3 py-1.5">
          <Badge tone={SEVERITY_TONE[event.severity]}>{KIND_LABEL[event.kind]}</Badge>
          <span className="min-w-0 flex-1 text-muted">
            {event.slug ? (
              <Link href={`/trend/${event.slug}`} className="text-text hover:text-accent">
                {event.phrase ?? event.slug}
              </Link>
            ) : null}{' '}
            {event.message}
          </span>
          <span className="shrink-0 text-dim">
            <Ago at={event.at} />
          </span>
        </li>
      ))}
    </ul>
  );
}
