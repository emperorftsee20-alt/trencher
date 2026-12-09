"use client";
import Link from "next/link";
import { ContractsBanner, IndexerBadge } from "@/components/status";
import { TokenTable } from "@/components/TokenTable";
import { LinkButton, Panel, SkeletonRows, Stat } from "@/components/ui";
import { fmtUsd } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { TokenView } from "@/lib/queries";

function Cube() {
  const faces = ["rotateY(0deg)", "rotateY(90deg)", "rotateY(180deg)", "rotateY(270deg)", "rotateX(90deg)", "rotateX(-90deg)"];
  return (
    <div className="scene" aria-hidden>
      <div className="cube">
        {faces.map((f, i) => (
          <div key={i} className="face" style={{ transform: `${f} translateZ(130px)` }} />
        ))}
        <div className="inner">
          {faces.map((f, i) => (
            <div key={i} className="face" style={{ transform: `${f} translateZ(60px)` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default function Home() {
  const tokens = useApi<{ tokens: TokenView[] }>("/api/tokens", 20000);
  const proto = useApi<any>("/api/protocol", 30000); // eslint-disable-line @typescript-eslint/no-explicit-any
  const list = tokens.data?.tokens ?? [];
  const trending = [...list].sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, 6);
  const recent = list.slice(0, 6);
  return (
    <div className="space-y-14">
      <section className="page-in grid items-center gap-10 py-6 lg:grid-cols-[1.25fr_1fr]">
        <div>
          <div className="mono mb-5 inline-flex items-center gap-2 rounded-md border border-line px-2.5 py-1 text-[11px] uppercase tracking-widest text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-up" /> Ethereum · Sepolia testnet
          </div>
          <h1 className="text-[40px] font-semibold leading-[1.08] tracking-tight sm:text-[56px]">
            Launch a token.<br />
            <span className="text-muted">Trade it on a real pool.</span>
          </h1>
          <p className="mt-6 max-w-xl text-[15px] leading-relaxed text-muted">
            Fixed 1B supply. A 0–4% tax you choose. A Uniswap V3 pool with permanently locked liquidity.
            Every number on this page is indexed from the chain.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <LinkButton href="/create" variant="primary" size="lg">Launch a token</LinkButton>
            <LinkButton href="/explore" size="lg">Explore tokens</LinkButton>
            <LinkButton href="/docs" variant="ghost" size="lg">How it works</LinkButton>
          </div>
        </div>
        <div className="hidden items-center justify-center lg:flex"><Cube /></div>
      </section>

      <ContractsBanner />

      <section className="page-in neu grid grid-cols-2 gap-6 p-6 md:grid-cols-5" style={{ animationDelay: "80ms" }}>
        <Stat label="Tokens launched" value={proto.data ? proto.data.tokens : "—"} />
        <Stat label="Trading live" value={proto.data ? proto.data.active : "—"} />
        <Stat label="24h volume" value={proto.data ? fmtUsd(proto.data.volume24hUsd) : "—"} sub="indexed swaps" />
        <Stat label="Pool liquidity" value={proto.data ? fmtUsd(proto.data.liquidityUsd) : "—"} sub="2× quote reserve" />
        <Stat label="Traders" value={proto.data ? proto.data.traders : "—"} />
      </section>

      <div className="page-in" style={{ animationDelay: "140ms" }}>
        <Panel title="Trending · 24h volume" pad={false} action={<Link href="/explore" className="text-[12px] text-muted hover:text-fg">View all →</Link>}>
          {tokens.isLoading ? <SkeletonRows /> : <TokenTable tokens={trending.filter((t) => t.volume24hUsd > 0)} empty="No swaps in the last 24 hours. Trending ranks by indexed 24h USD volume only." />}
        </Panel>
      </div>
      <div className="page-in" style={{ animationDelay: "200ms" }}>
        <Panel title="Recently launched" pad={false} action={<Link href="/launchpad" className="text-[12px] text-muted hover:text-fg">Launchpad →</Link>}>
          {tokens.isLoading ? <SkeletonRows /> : <TokenTable tokens={recent} />}
        </Panel>
      </div>

      <section className="page-in grid gap-5 md:grid-cols-3" style={{ animationDelay: "260ms" }}>
        {[
          ["Starts at a $5k FDV", "The pool opens at a fixed $5,000 FDV with a token-only ask in a Uniswap V3 pool. No bonding curve. The LP position is locked in a contract with no withdrawal function."],
          ["Tax you control", "Buy and sell tax are set at launch (max 4% each) and can only be lowered. 10% goes to the protocol; the other 90% is split creator / burn / holders as the creator chose."],
          ["Dev buy, no gate", "The creator may buy up to 4% of supply through the pool. It is optional and never gates trading: the public can buy and sell as soon as liquidity exists."],
        ].map(([t, d]) => (
          <div key={t} className="neu p-6">
            <h3 className="mb-2 text-[15px] font-semibold">{t}</h3>
            <p className="text-[13px] leading-relaxed text-muted">{d}</p>
          </div>
        ))}
      </section>
      <div className="text-center"><IndexerBadge /></div>
    </div>
  );
}
