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

## Deploy to Cloudflare Workers

The app runs on Workers through the OpenNext adapter. `wrangler.jsonc` and `open-next.config.ts`
hold the whole configuration; there is no R2 bucket to provision because every page and route is
`force-dynamic`, so there is nothing to cache.

```bash
npm run cf:build     # opennextjs-cloudflare build — bundles the worker into .open-next/
npm run cf:preview   # builds, then runs that bundle locally on workerd (wrangler dev)
npm run cf:deploy    # builds, then opennextjs-cloudflare deploy (populate cache + wrangler deploy)
```

Every one of those starts with a build on purpose: `opennextjs-cloudflare preview` and `deploy` both
read the compiled config out of `.open-next/.build/`, and exit with `Could not find compiled Open
Next config` when it is not there. They never build for you.

`cf:prepare` (run by all three) deletes `node_modules/sharp` and `node_modules/@img` first: they are
native addons that esbuild cannot bundle and Workers cannot load. `npm install` puts them back. See
the header of `scripts/cf-strip-native-image.mjs` for why `--omit=optional` is not a substitute.

### From CI (Cloudflare Workers Builds)

This app is a subdirectory of a repository whose root holds a Foundry/Python project and no
`package.json`, so the build settings have to point at it explicitly:

| Setting | Value |
| --- | --- |
| Root directory | `trencher` |
| Build command | `node scripts/cf-strip-native-image.mjs && npx opennextjs-cloudflare build` |
| Deploy command | `npx opennextjs-cloudflare deploy` |
| Version command | `npx opennextjs-cloudflare upload` |

The build command spells out the adapter's own CLI rather than `npm run cf:build` so that CI does not
depend on this repo's script names. `npx wrangler deploy` also works — it is what the adapter shells
out to — but the adapter command is the documented entry point and it populates the cache first.
`upload` is the same thing without promoting the version, which is what non-production branches want.

There is no `npm ci` in the build command: Workers Builds already runs `npm clean-install` on the root
directory before it hands over. Adding another one just installs 595 packages a second time.

Keep build and deploy in their own fields. Putting the build into the deploy command field skips the
build step, and both then run from the repository root where `npm` finds no `package.json` at all.

A build command is not optional here: `.open-next/` is git-ignored, so the worker bundle only exists
if CI builds it. With no build and the wrong root, `wrangler deploy` runs against a tree with no
`wrangler.jsonc` in sight and fails with `Could not detect a directory containing static files` — it
fell back to guessing the project was an assets-only Worker, because nothing told it there was a
`main` to deploy. Node is pinned by `.nvmrc` because Next 16 requires >= 20.9.

`wrangler.jsonc` and `open-next.config.ts` must both be committed for CI to work at all: when either
is missing the adapter tries to *ask* whether it should create one, which a non-interactive build
cannot answer.

Secrets are **not** in `wrangler.jsonc` — `vars` there is plaintext. Set each one on the worker
(dashboard → the worker → Settings → Variables and Secrets, or from a machine that is logged in):

```bash
npx wrangler secret put XAI_API_KEY      # repeat for every key you use
npx wrangler secret put DATABASE_URL
npx wrangler secret put SCAN_TOKEN
```

For `cf:preview`, put the same values in `.dev.vars` (git-ignored, same format as `.env.local`).

Two things differ from a long-lived Node deploy:

- **`DATABASE_URL` must speak HTTP.** Workers has no TCP sockets, so `src/db/index.ts` selects the
  `neon-http` driver there and the `postgres-js` path is never bundled. A plain Postgres host will
  fail to connect and the app falls back to memory-only.
- **The background scanner cannot run.** `SCANNER_ENABLED` is pinned to `0` in `wrangler.jsonc`
  because the `setInterval` loops in `src/pipeline/scanner.ts` need a process that outlives a
  request. Drive scanning externally instead — any scheduler that can issue
  `curl -X POST https://<worker>/api/scan -H "Authorization: Bearer $SCAN_TOKEN"` on the cadence you
  want. With no scheduler the board simply stays empty and `/providers` says why.

## What it will not do

- Build, sign or send a transaction. `netEdgePct` is an estimate after round-trip fees, price impact
  on both legs and gas; a spread is only called viable when that number is **strictly positive**.
- Present a model estimate as a measurement. Those rows carry an `est` badge and an `llm:` source.
- Claim confidence it does not have. `UNKNOWN` is a real answer, and a partial score always ships
  with its coverage and the list of components that could not be measured.
