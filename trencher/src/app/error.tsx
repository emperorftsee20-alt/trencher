'use client';

/**
 * Render-time failures must not blank the console: an operator needs to know the
 * page broke rather than believe the board is empty. The message is shown as-is,
 * and the retry re-runs the server render.
 */

export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <div className="panel border-danger px-4 py-6">
      <h1 className="text-[17px] text-danger">This page failed to render</h1>
      <p className="mt-2 max-w-[720px] text-muted">
        The data layer threw while building this view. Nothing was written and no provider was
        charged for a retry.
      </p>
      <pre className="mt-3 overflow-x-auto rounded border border-line bg-panel2 px-3 py-2 text-dim">
        {error.message}
      </pre>
      <button
        type="button"
        onClick={reset}
        className="mt-3 rounded border border-accent px-3 py-1 text-accent hover:bg-panel2"
      >
        retry
      </button>
    </div>
  );
}
