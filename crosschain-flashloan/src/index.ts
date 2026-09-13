// CLI entrypoint. Three commands:
//   scan       — continuous multi-chain price scan (read-only, Ctrl-C to stop)
//   quote      — one-shot: connect chains, quote the core pairs, print
//   arbitrage  — scan + detect + profit-calc; executes only when
//                PRIVATE_KEY set AND AUTO_EXECUTE=true (default false)
// No command prints usage. Everything defaults to read-only.

import {formatUnits} from "viem";
import {connectChains} from "./chains/index.js";
import {scanOnce, startScanner} from "./scanner/scanner.js";
import {detectSameChain} from "./arbitrage/detect.js";
import {detectCrossChain} from "./arbitrage/crossChain.js";
import {executionGate, planExecution} from "./execution/pipeline.js";
import {executeLive} from "./execution/live.js";
import {env} from "./config/env.js";

function line(...parts: string[]): void {
  process.stdout.write(parts.join(" ") + "\n");
}

function bpsPct(bps: bigint): string {
  const sign = bps < 0n ? "-" : "";
  const abs = bps < 0n ? -bps : bps;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}%`;
}

async function cmdQuote(): Promise<void> {
  const {connected, skipped} = connectChains();
  for (const s of skipped) line(`[skip] ${s.name}: ${s.reason}`);
  if (connected.length === 0) throw new Error("no chains connected — check .env");
  const result = await scanOnce(connected);
  line(`\n=== quotes (${result.quotes.length} in ${result.tookMs}ms) ===`);
  for (const q of [...result.quotes].sort((a, b) => (a.amountOut < b.amountOut ? 1 : -1))) {
    line(
      `${q.chain.padEnd(10)} ${q.venueKey.padEnd(14)} ${q.tokenIn}->${q.tokenOut}`,
      `${formatUnits(q.amountIn, q.decimalsIn)} -> ${formatUnits(q.amountOut, q.decimalsOut)}`,
      `@block ${q.blockNumber}`,
    );
  }
}

async function cmdScan(): Promise<void> {
  const {connected, skipped} = connectChains();
  for (const s of skipped) line(`[skip] ${s.name}: ${s.reason}`);
  if (connected.length === 0) throw new Error("no chains connected — check .env");
  line(`scanning ${connected.map((c) => c.def.name).join(", ")} every ${env().scanIntervalMs}ms — Ctrl-C to stop`);
  let pass = 0;
  startScanner(connected, {
    onPass: async (r) => {
      pass += 1;
      const best = r.quotes.length
        ? `${r.quotes.length} quotes, head venue ${r.quotes[0]!.venueKey} on ${r.quotes[0]!.chain}`
        : "no quotes";
      line(`[pass ${pass}] ${new Date().toISOString()} ${best} (${r.tookMs}ms)${r.errors.length ? ` errors: ${r.errors.length}` : ""}`);
    },
  });
}

async function cmdArbitrage(): Promise<void> {
  const {connected, skipped} = connectChains();
  for (const s of skipped) line(`[skip] ${s.name}: ${s.reason}`);
  if (connected.length === 0) throw new Error("no chains connected — check .env");

  const gate = executionGate();
  line(`mode: ${gate ?? "ARMED — execution enabled"}`);
  if (gate) line(`gate: ${gate}`);

  const gasPrices = new Map<number, bigint>();
  await Promise.all(
    connected.map(async (c) => {
      try {
        gasPrices.set(c.def.chainId, await c.client.getGasPrice());
      } catch {
        gasPrices.set(c.def.chainId, 0n);
      }
    }),
  );

  let pass = 0;
  startScanner(connected, {
    onPass: async (r) => {
      pass += 1;
      const opportunities = detectSameChain(r.quotes, gasPrices);
      const cross = await detectCrossChain(r.quotes, connected, gasPrices);
      const summary = `${r.quotes.length} quotes, ${opportunities.length} same-chain, ${cross.length} cross-chain`;
      line(`[pass ${pass}] ${summary} (${r.tookMs}ms)`);
      for (const opp of opportunities) {
        line(
          `  OPP ${opp.shape} ${opp.originChain}->${opp.destinationChain}`,
          `${opp.stable}->${opp.intermediate}->${opp.stable}`,
          `net ${formatUnits(opp.profit.netProfit, 18)} (${bpsPct(opp.profit.netBps)})`,
        );
        const plan = planExecution(opp, connected);
        for (const step of plan.steps) line(`    - [${step.kind}] ${step.description}`);
        if (gate) {
          line(`    (not executed: ${gate})`);
        } else {
          line(`    (armed — re-checking at head before send)`);
          const result = await executeLive(opp, connected);
          if (!result.attempted) {
            line(`    (dropped: ${result.reason})`);
          } else if (result.success) {
            line(`    ✓ EXECUTED tx ${result.txHash}`);
          } else {
            line(`    ✗ FAILED tx ${result.txHash ?? "?"} — ${result.reason}`);
          }
        }
      }
      for (const c of cross) {
        // [OPPORTUNITY] block per spec: asset, legs, amounts, costs, class.
        const net = c.opportunity ? formatUnits(c.opportunity.profit.netProfit, c.opportunity.stable === "WETH" ? 18 : 6) : "—";
        const netPct = c.opportunity ? ` (${bpsPct(c.opportunity.profit.netBps)})` : "";
        line(`  [OPPORTUNITY]`);
        line(`    Token: ${c.asset}`);
        line(`    BUY  ${c.buy.chain.padEnd(10)} ${c.buy.tokenIn}->${c.buy.tokenOut} ${formatUnits(c.buy.amountIn, c.buy.decimalsIn)} -> ${formatUnits(c.buy.amountOut, c.buy.decimalsOut)} @ ${c.buy.venueKey}`);
        line(`    SELL ${c.sell.chain.padEnd(10)} ${c.sell.tokenIn}->${c.sell.tokenOut} ${formatUnits(c.sell.amountIn, c.sell.decimalsIn)} -> ${formatUnits(c.sell.amountOut, c.sell.decimalsOut)} @ ${c.sell.venueKey}`);
        if (c.opportunity) {
          const costs = c.opportunity.profit.costs;
          line(`    Relay fee: ${bpsPct(costs.relayFeeBps)}  Gas: ~${formatUnits(costs.gasCostBase, 6)} stable  Slippage: ${costs.slippageBps} bps`);
          line(`    NET PROFIT: ${net}${netPct}`);
        } else {
          line(`    NET PROFIT: not calculated — no fast execution path`);
        }
        line(`    Route: ${c.originChain} -> ${c.destinationChain}`);
        line(`    Execution: ${c.executionClass}${c.note ? ` (${c.note})` : ""}`);
      }
    },
  });
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? "";
  switch (cmd) {
    case "scan":
      return cmdScan();
    case "quote":
      return cmdQuote();
    case "arbitrage":
      return cmdArbitrage();
    default:
      line("usage: npm run {scan|quote|arbitrage}");
      line("  scan      continuous read-only price scan");
      line("  quote     one-shot quote dump");
      line("  arbitrage scan + detect + (opt-in) execute");
      process.exitCode = cmd === "" ? 1 : 0;
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
