# Trencher

Social-first meme coin discovery: finds cultural memes **before** Crypto Twitter tokenizes them, and
shows exactly which data was measured and which was missing.

The design rule the whole app obeys: **a missing provider is never rendered as a zero.** An
unconfigured key makes a provider report `NOT_CONFIGURED`, the score drops that component and
renormalises the remaining weights, and the board explains itself in the provider's own words. No
number is ever invented to fill a gap.

## Quick start

```bash
npm install
npm run dev          # http://localhost:3000
```

It runs with **no credentials at all**: the board comes up empty and tells you which keys are
missing. Add keys to `.env.local` to give it data.

| Variable | Effect when unset |
| --- | --- |
| `XAI_API_KEY` | No trend discovery at all — nothing reaches the board. |
| `X_BEARER_TOKEN` | No X measurement; social numbers fall back to model estimates, tagged `est`. |
| `DATABASE_URL` | Runs in memory only; history is lost on restart. |
| `SCAN_TOKEN` | `POST /api/scan` refuses every request (a manual pass spends paid quota). |
| `SOLANA_RPC_URL`, `BASE_RPC_URL`, `ROBINHOOD_RPC_URL` | Public endpoints are used. |
| `MORALIS_API_KEY`, `BIRDEYE_API_KEY`, `GMGN_API_*` | Those enrichment providers stay off. |
| `SCANNER_ENABLED=0` | Serves the API and UI without any background scanning. |

See `src/lib/env.ts` for every knob, including the three scan intervals and `MAX_ACTIVE_TRENDS`.

## Pages

| Route | What it answers |
| --- | --- |
| `/` | Ranked board: lifecycle rail, score, coverage, liquidity, transitions feed, top spreads. Filters live in the URL (`?q=&stage=&actionable=1&tokenized=1&minScore=`), so a view is shareable and works without JS. |
| `/trend/[slug]` | One trend: score breakdown with redistributed weights, timeline, community spread, on-chain confirmation, matched tokens with risk, measurement history, provenance. |
| `/arbitrage` | Every cross-venue spread with its cost assumptions. Analysis only. |
| `/providers` | Per-provider health, latency and the reason for each unusable one. |

## API

All handlers are dynamic and `no-store`, and every response carries `generatedAt`.

| Endpoint | Notes |
| --- | --- |
| `GET /api/dashboard` | One coherent snapshot — what `/` renders. |
| `GET /api/trends` | `?stage=&actionable=1&tokenized=1&minScore=&q=&limit=` — returns `blockers` when empty. |
| `GET /api/trends/[slug]` | 404 with a hint when the trend has no evaluation yet. |
| `GET /api/feed` | `?limit=&severity=&slug=` |
| `GET /api/providers` | Health registry plus the blocker list. |
| `GET /api/arbitrage` | Positive-edge rows only; `?all=1` includes negative ones. Always `executable: false`. |
| `GET /api/health` | Always 200; the verdict is in the body (`operational` / `degraded` / `blind`). |
| `POST /api/scan` | Runs one full cycle. Requires `Authorization: Bearer $SCAN_TOKEN` or `x-scan-token`, compared in constant time. Closed by design when `SCAN_TOKEN` is unset. |

## Scripts

```bash
npm test           # 216 unit tests, no network
npm run typecheck
npm run build
npm run scan:once  # one discovery→verify→market cycle from the CLI
npm run probe:providers
npm run db:generate && npm run db:migrate   # Postgres history (optional)
```

## What it will not do

- Build, sign or send a transaction. `netEdgePct` is an estimate after round-trip fees, price impact
  on both legs and gas; a spread is only called viable when that number is **strictly positive**.
- Present a model estimate as a measurement. Those rows carry an `est` badge and an `llm:` source.
- Claim confidence it does not have. `UNKNOWN` is a real answer, and a partial score always ships
  with its coverage and the list of components that could not be measured.
