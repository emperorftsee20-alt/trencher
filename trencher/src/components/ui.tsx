/**
 * Presentational primitives. No data fetching, no business rules — every number
 * arrives already computed by the read-model so the UI cannot disagree with the
 * API. Colour carries meaning only: stage, risk, and direction.
 */

import { formatAge, formatPct } from '@/lib/util';

export type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'muted' | 'early' | 'text';

const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  accent: 'text-accent',
  muted: 'text-muted',
  early: 'text-early',
  text: 'text-text',
};

const TONE_BORDER: Record<Tone, string> = {
  ok: 'border-ok',
  warn: 'border-warn',
  danger: 'border-danger',
  accent: 'border-accent',
  muted: 'border-line',
  early: 'border-early',
  text: 'border-line',
};

export function Panel({
  title,
  subtitle,
  right,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel flex min-w-0 flex-col ${className}`}>
      {title !== undefined && (
        <header className="flex items-baseline gap-3 border-b border-line px-3 py-2">
          <h2 className="font-semibold tracking-wide text-text uppercase">{title}</h2>
          {subtitle !== undefined && <span className="truncate text-dim">{subtitle}</span>}
          {right !== undefined && <div className="ml-auto text-dim">{right}</div>}
        </header>
      )}
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = 'text',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
}) {
  return (
    <div className="panel px-3 py-2">
      <div className="text-dim uppercase">{label}</div>
      <div className={`tabular text-[19px] leading-tight ${TONE_TEXT[tone]}`}>{value}</div>
      {hint !== undefined && <div className="truncate text-dim">{hint}</div>}
    </div>
  );
}

export function Badge({
  children,
  tone = 'muted',
  title,
}: {
  children: React.ReactNode;
  tone?: Tone;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-block rounded border px-1 ${TONE_BORDER[tone]} ${TONE_TEXT[tone]}`}
    >
      {children}
    </span>
  );
}

/** Horizontal meter. `pct` is clamped, so a bad input cannot overflow the row. */
export function Bar({ pct, tone = 'accent' }: { pct: number; tone?: Tone }) {
  const width = Math.max(0, Math.min(100, pct));
  const color =
    tone === 'ok'
      ? 'var(--ok)'
      : tone === 'warn'
        ? 'var(--warn)'
        : tone === 'danger'
          ? 'var(--danger)'
          : tone === 'early'
            ? 'var(--early)'
            : 'var(--accent)';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded bg-panel2" aria-hidden>
      <div className="h-full rounded" style={{ width: `${width}%`, background: color }} />
    </div>
  );
}

/**
 * Relative timestamp. Rendered on the server and left alone on the client:
 * `suppressHydrationWarning` because the clock has moved on by the time the
 * markup hydrates, and a few seconds of drift is not worth a client bundle.
 */
export function Ago({ at, prefix = '' }: { at?: number; prefix?: string }) {
  if (at === undefined) return <span className="text-dim">—</span>;
  return (
    <span suppressHydrationWarning title={new Date(at).toISOString()}>
      {prefix}
      {formatAge(Date.now() - at)} ago
    </span>
  );
}

/** Signed percentage, coloured by direction. Neutral when unknown. */
export function Delta({ pct, digits = 0 }: { pct?: number; digits?: number }) {
  if (pct === undefined || !Number.isFinite(pct)) return <span className="text-dim">—</span>;
  const tone = pct > 1 ? 'text-ok' : pct < -1 ? 'text-danger' : 'text-muted';
  return <span className={`tabular ${tone}`}>{formatPct(pct, digits)}</span>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-3 py-4 text-muted">{children}</p>;
}
