import Link from 'next/link';

/**
 * A slug that is not on the board is the normal case, not a bug: trends are
 * pruned once they saturate or go quiet. Say that instead of showing a bare 404.
 */
export default function NotFound() {
  return (
    <div className="panel px-4 py-6">
      <h1 className="text-[17px] text-text">Not tracked</h1>
      <p className="mt-2 max-w-[640px] text-muted">
        No evaluated trend exists at this address. A phrase is only evaluated after a discovery pass
        has proposed it and a verification pass has measured it, and records are pruned once the
        active-trend cap is exceeded.
      </p>
      <p className="mt-3">
        <Link href="/" className="text-accent hover:underline">
          ← back to the board
        </Link>
      </p>
    </div>
  );
}
