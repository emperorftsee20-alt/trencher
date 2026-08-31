/**
 * Filters as a plain GET form: no client bundle, shareable URLs, and it still
 * works with JavaScript disabled. The board is the kind of page people paste to
 * each other, so the query string is the state.
 */

import { STAGE_LABELS, STAGE_ORDER } from '@/scoring/stage';

export interface BoardFilters {
  q?: string;
  stage?: string;
  actionable: boolean;
  tokenized: boolean;
  minScore?: number;
}

export function FilterBar({ filters }: { filters: BoardFilters }) {
  return (
    <form
      method="get"
      action="/"
      className="flex flex-wrap items-end gap-3 px-3 py-2"
      role="search"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="q" className="text-dim uppercase">
          Search
        </label>
        <input
          id="q"
          name="q"
          type="search"
          defaultValue={filters.q ?? ''}
          placeholder="phrase, alias, ticker, address"
          className="w-[260px] rounded border border-line bg-panel2 px-2 py-1 text-text placeholder:text-dim"
        />
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="stage" className="text-dim uppercase">
          Stage
        </label>
        <select
          id="stage"
          name="stage"
          defaultValue={filters.stage ?? ''}
          className="rounded border border-line bg-panel2 px-2 py-1 text-text"
        >
          <option value="">any</option>
          {STAGE_ORDER.map((stage) => (
            <option key={stage} value={stage}>
              {STAGE_LABELS[stage]}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="minScore" className="text-dim uppercase">
          Min score
        </label>
        <input
          id="minScore"
          name="minScore"
          type="number"
          min={0}
          max={100}
          defaultValue={filters.minScore ?? ''}
          className="w-[90px] rounded border border-line bg-panel2 px-2 py-1 text-text"
        />
      </div>

      <label className="flex items-center gap-1.5 text-muted">
        <input type="checkbox" name="actionable" value="1" defaultChecked={filters.actionable} />
        actionable only
      </label>

      <label className="flex items-center gap-1.5 text-muted">
        <input type="checkbox" name="tokenized" value="1" defaultChecked={filters.tokenized} />
        has token
      </label>

      <button
        type="submit"
        className="rounded border border-accent px-3 py-1 text-accent hover:bg-panel2"
      >
        Apply
      </button>
      <a href="/" className="text-dim hover:text-accent">
        reset
      </a>
    </form>
  );
}
