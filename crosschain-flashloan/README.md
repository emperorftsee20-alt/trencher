# crosschain-flashloan

Live cross-chain arbitrage engine: DEX scanner → opportunity detector → profit
calculator → flash loan → DEX execution → Relay settlement → ZeroDev
sponsored execution → profit receiver.

Read-only by default. Nothing is ever signed or sent unless `PRIVATE_KEY` is
set **and** `AUTO_EXECUTE=true`.

## Commands

```bash
npm run quote       # one-shot quote dump across every connected chain
npm run scan        # continuous read-only price scan (Ctrl-C to stop)
npm run arbitrage   # scan + detect + profit-calc; prints [OPPORTUNITY] blocks
npm test            # vitest (42 tests)
npm run typecheck   # tsc --noEmit
```

## Chains

| Chain | id | Quotes | Flash loans | Relay | ZeroDev | Notes |
|---|---|---|---|---|---|---|
| ethereum | 1 | ✅ uniswapV2/V3, sushiswap | ✅ Morpho 0 bps / Aave | ✅ | ✅ | QuoterV2 inert behind some RPCs → V2 router path |
| base | 8453 | ✅ uniswapV3, aerodrome, pancakeswapV3, sushi, slipstream pool-direct | ✅ Morpho 0 bps | ✅ | ✅ | USDC dominant stable |
| arbitrum | 42161 | ✅ | ✅ Aave | ✅ | ✅ | |
| lisk | 1135 | ✅ solidly V2 pool-direct, slipstream slot0 | ❌ none deployed | ✅ native only | ❌ not supported | LSK native; no router known |
| robinhood | 4663 | ✅ pool-direct slot0 | ❌ | ✅ | ✅ | USDG stable |
| bsc | 56 | ✅ | ✅ Aave | ✅ | ✅ | |
| core | 1116 | ⏸ pending live probe | ❌ | ❓ | ❓ | registered, capabilities false until probed |

Every address in `src/chains/*.ts` was probed live against the chain's RPC —
symbols, decimals, pool composition — never copied from a listing.

## Token discovery

The scanner is registry-driven, not hardcoded to WETH/USDC. Each chain
declares:

- `tokens` — wrapped native + stables, with a `stablePreference` order
  matching where liquidity actually sits (USDT on Ethereum/Arbitrum/BSC,
  USDC on Base, USDC.e on Lisk, USDG on Robinhood).
- `volatileTokens` — live-probed volatile assets with real liquidity.
  Currently: **LSK** (Lisk native `0xac48…1a24`, same address on Base —
  same-address bridging makes the mapping exact), **WBTC** (Lisk).

Per pass the scanner quotes, for every connected chain: WETH↔stable, each
volatile↔stable, each volatile↔WETH — both directions, all venues. Where an
asset has no direct stable pool (LSK on Base lives only in WETH pools), it
synthesizes a two-hop quote `asset→WETH→stable` from two live quotes, so
slippage on both legs is inside the numbers. Synthetic venues are labelled
`synth(<legA>+<legB>)`.

Rejected during discovery (fake/manipulated, documented so nobody re-adds
them): the Ethereum "LSK" pools (`0x5585…` — $182M one-sided pool, $0.29
volume; `0x6033…` — slot0 prices LSK at ~1e-12 USDT) and Robinhood LSK
(`0xb811…` — pool reverts on slot0/getAmountOut).

## Quote paths

1. **Router staticcall** — V2 `getAmountsOut` (Uniswap/Sushi/Pancake) and
   Solidly `Route[]` (Aerodrome).
2. **QuoterV2 staticcall** — V3 `quoteExactInputSingle`, fee-tier probing.
3. **Pool-direct Solidly V2** — `pool.getAmountOut(amountIn, tokenIn)`, the
   exact CFMM math incl. fees; used where no router is known (Lisk).
4. **Pool-direct slot0 spot** — for CL pools no quoter can see (Slipstream,
   Robinhood). Pre-fee spot; scanning-grade, not execution sizing.

Every pool-direct quote is gated on the pool actually serving the requested
pair (token0/token1 membership, cached per deployment) — without the gate a
pool happily answers for a pair it does not hold and the quote gets
mislabeled.

## Opportunity engine

- **Same-chain cross-venue** (`detectSameChain`) — buy on venue A, sell on
  venue B, one chain, atomic via flash loan.
- **Cross-chain** (`detectCrossChain`) — buy on chain A, move the asset,
  sell on chain B. Every candidate is probed against the live Relay API and
  classified:

  | Class | Meaning |
  |---|---|
  | `ATOMIC` | both legs on one chain (flash-loan atomic) |
  | `CROSS_CHAIN_FAST` | Relay quotes a live route; full net-profit math runs |
  | `BRIDGE_REQUIRED` | no Relay route, but same-address deployment ⇒ canonical bridge exists (slow) |
  | `NOT_EXECUTABLE` | no known path — spread is reported, profit is not |

  WETH routes are probed as **native** (Relay's currency universe is native
  ETH, not WETH). LSK has no Relay route — Lisk↔Base LSK is honestly
  reported `BRIDGE_REQUIRED`, not dressed up as executable.

- Profit math is bigint end-to-end (no floating point for token amounts);
  gas conversion uses exact integer `num/den` rates from live WETH→stable
  quotes.

## Safety invariants

- `PRIVATE_KEY` unset ⇒ read-only, nothing is signed.
- `AUTO_EXECUTE=false` (default) ⇒ opportunities logged, never executed.
- Every opportunity is re-checked at head immediately before any send; if
  the edge is gone the route is dropped.
- Registry addresses are probed-live and capability flags are honest — a
  chain without a working flash-loan provider says so and the pipeline never
  assumes one.

## Env

See `.env.example`. `LISK_RPC_URL=https://rpc.api.lisk.com` (public) works
out of the box.
