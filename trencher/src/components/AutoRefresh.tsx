'use client';

/**
 * Periodic re-render of the current server component tree.
 *
 * `router.refresh()` re-runs the page on the server, so the panels update from
 * the in-process store without a client-side data layer. Refresh pauses while
 * the tab is hidden — a backgrounded dashboard should not keep the event loop
 * busy — and the interval is user-controllable because this page is meant to be
 * left open on a second screen.
 */

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

const OPTIONS = [0, 10, 30, 60] as const;

export function AutoRefresh({ seconds = 30 }: { seconds?: number }) {
  const router = useRouter();
  const [interval, setIntervalSeconds] = useState<number>(seconds);
  const [refreshedAt, setRefreshedAt] = useState<number | undefined>();
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => {
    if (interval === 0) return;
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      router.refresh();
      setRefreshedAt(Date.now());
    };
    timer.current = setInterval(tick, interval * 1000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [interval, router]);

  return (
    <span className="flex items-center gap-2">
      <label htmlFor="refresh" className="text-dim uppercase">
        Refresh
      </label>
      <select
        id="refresh"
        value={interval}
        onChange={(event) => setIntervalSeconds(Number(event.target.value))}
        className="rounded border border-line bg-panel2 px-1 py-0.5 text-muted"
      >
        {OPTIONS.map((option) => (
          <option key={option} value={option}>
            {option === 0 ? 'off' : `${option}s`}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => {
          router.refresh();
          setRefreshedAt(Date.now());
        }}
        className="rounded border border-line px-2 py-0.5 text-muted hover:border-accent hover:text-accent"
      >
        now
      </button>
      {refreshedAt !== undefined && (
        <span className="text-dim" suppressHydrationWarning>
          {new Date(refreshedAt).toLocaleTimeString()}
        </span>
      )}
    </span>
  );
}
