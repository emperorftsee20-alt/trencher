import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/**
 * Schema notes
 * ------------
 * Snapshot tables are append-only and carry a `capturedAt` index because every
 * acceleration metric in the scoring engine is a diff between two snapshots.
 * `src/db/retention.ts` downsamples and prunes them.
 *
 * Money and ratios are `double precision`: these are analytics inputs, never
 * ledger balances, and every provider already hands us float JSON.
 */

export const chains = pgTable('chains', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  kind: text('kind').notNull(),
  evmChainId: integer('evm_chain_id'),
  nativeSymbol: text('native_symbol').notNull(),
  explorer: text('explorer').notNull(),
});

export const dexes = pgTable(
  'dexes',
  {
    id: serial('id').primaryKey(),
    chainId: text('chain_id').notNull(),
    dexId: text('dex_id').notNull(),
    label: text('label').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('dexes_chain_dex_uq').on(t.chainId, t.dexId)],
);

export const socialTrends = pgTable(
  'social_trends',
  {
    slug: text('slug').primaryKey(),
    phrase: text('phrase').notNull(),
    description: text('description').notNull().default(''),
    origin: text('origin'),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    communities: jsonb('communities').$type<string[]>().notNull().default([]),
    researcher: text('researcher').notNull(),
    citations: jsonb('citations').$type<string[]>().notNull().default([]),
    stage: text('stage').notNull().default('DISCOVERY'),
    /** Latest computed Early Score, denormalised so ranking queries stay cheap. */
    earlyScore: doublePrecision('early_score'),
    earlyScoreBreakdown: jsonb('early_score_breakdown').$type<unknown>(),
    socialVelocityPct: doublePrecision('social_velocity_pct'),
    communitySpread: doublePrecision('community_spread'),
    organicPct: doublePrecision('organic_pct'),
    contaminationPct: doublePrecision('contamination_pct'),
    cryptoAwareness: doublePrecision('crypto_awareness'),
    tokenCount: integer('token_count').notNull().default(0),
    trendDetectedAt: timestamp('trend_detected_at', { withTimezone: true }).notNull().defaultNow(),
    firstSocialSignalAt: timestamp('first_social_signal_at', { withTimezone: true }),
    firstCryptoSignalAt: timestamp('first_crypto_signal_at', { withTimezone: true }),
    firstTokenDetectedAt: timestamp('first_token_detected_at', { withTimezone: true }),
    firstLiquidityAt: timestamp('first_liquidity_at', { withTimezone: true }),
    firstVolumeSpikeAt: timestamp('first_volume_spike_at', { withTimezone: true }),
    firstTokenizedChain: text('first_tokenized_chain'),
    archived: boolean('archived').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('social_trends_early_score_idx').on(t.earlyScore),
    index('social_trends_stage_idx').on(t.stage),
    index('social_trends_updated_idx').on(t.updatedAt),
    index('social_trends_detected_idx').on(t.trendDetectedAt),
  ],
);

export const socialSnapshots = pgTable(
  'social_snapshots',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull(),
    window: text('window').notNull(),
    posts: integer('posts').notNull().default(0),
    uniqueAuthors: integer('unique_authors').notNull().default(0),
    engagement: bigint('engagement', { mode: 'number' }).notNull().default(0),
    organicPosts: integer('organic_posts').notNull().default(0),
    cryptoPosts: integer('crypto_posts').notNull().default(0),
    cryptoAuthors: integer('crypto_authors').notNull().default(0),
    communityCounts: jsonb('community_counts').$type<Record<string, number>>().notNull().default({}),
    source: text('source').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('social_snapshots_slug_time_idx').on(t.slug, t.capturedAt),
    index('social_snapshots_time_idx').on(t.capturedAt),
  ],
);

export const trendCommunities = pgTable(
  'trend_communities',
  {
    slug: text('slug').notNull(),
    category: text('category').notNull(),
    posts: integer('posts').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.slug, t.category] })],
);

export const cryptoAwareness = pgTable(
  'crypto_awareness',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull(),
    score: doublePrecision('score'),
    cryptoPostPct: doublePrecision('crypto_post_pct'),
    tokenCount: integer('token_count').notNull().default(0),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('crypto_awareness_slug_time_idx').on(t.slug, t.capturedAt)],
);

export const tokens = pgTable(
  'tokens',
  {
    id: serial('id').primaryKey(),
    chainId: text('chain_id').notNull(),
    address: text('address').notNull(),
    symbol: text('symbol').notNull(),
    name: text('name').notNull(),
    decimals: integer('decimals'),
    imageUrl: text('image_url'),
    links: jsonb('links').$type<{ type: string; url: string }[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('tokens_chain_address_uq').on(t.chainId, t.address),
    index('tokens_symbol_idx').on(t.symbol),
    index('tokens_chain_idx').on(t.chainId),
  ],
);

export const tokenCandidates = pgTable(
  'token_candidates',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull(),
    chainId: text('chain_id').notNull(),
    address: text('address').notNull(),
    symbol: text('symbol').notNull(),
    name: text('name').notNull(),
    confidence: doublePrecision('confidence').notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
    liquidityUsd: doublePrecision('liquidity_usd'),
    volume1h: doublePrecision('volume_1h'),
    volume24h: doublePrecision('volume_24h'),
    dexCount: integer('dex_count').notNull().default(0),
    pairCreatedAt: timestamp('pair_created_at', { withTimezone: true }),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('token_candidates_uq').on(t.slug, t.chainId, t.address),
    index('token_candidates_slug_idx').on(t.slug),
    index('token_candidates_conf_idx').on(t.confidence),
    index('token_candidates_liquidity_idx').on(t.liquidityUsd),
  ],
);

export const pools = pgTable(
  'pools',
  {
    id: serial('id').primaryKey(),
    chainId: text('chain_id').notNull(),
    dexId: text('dex_id').notNull(),
    pairAddress: text('pair_address').notNull(),
    baseAddress: text('base_address').notNull(),
    quoteSymbol: text('quote_symbol').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('pools_chain_pair_uq').on(t.chainId, t.pairAddress),
    index('pools_base_idx').on(t.chainId, t.baseAddress),
  ],
);

export const marketSnapshots = pgTable(
  'market_snapshots',
  {
    id: serial('id').primaryKey(),
    chainId: text('chain_id').notNull(),
    address: text('address').notNull(),
    dexId: text('dex_id').notNull(),
    pairAddress: text('pair_address').notNull(),
    priceUsd: doublePrecision('price_usd'),
    liquidityUsd: doublePrecision('liquidity_usd'),
    volume5m: doublePrecision('volume_5m'),
    volume1h: doublePrecision('volume_1h'),
    volume24h: doublePrecision('volume_24h'),
    buys5m: integer('buys_5m'),
    sells5m: integer('sells_5m'),
    buys1h: integer('buys_1h'),
    sells1h: integer('sells_1h'),
    marketCapUsd: doublePrecision('market_cap_usd'),
    source: text('source').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('market_snapshots_token_time_idx').on(t.chainId, t.address, t.capturedAt),
    index('market_snapshots_time_idx').on(t.capturedAt),
    index('market_snapshots_liquidity_idx').on(t.liquidityUsd),
    index('market_snapshots_volume_idx').on(t.volume24h),
  ],
);

export const trendScores = pgTable(
  'trend_scores',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull(),
    earlyScore: doublePrecision('early_score'),
    trendScore: doublePrecision('trend_score'),
    stage: text('stage').notNull(),
    breakdown: jsonb('breakdown').$type<unknown>(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('trend_scores_slug_time_idx').on(t.slug, t.capturedAt),
    index('trend_scores_score_idx').on(t.earlyScore),
    index('trend_scores_time_idx').on(t.capturedAt),
  ],
);

export const watchlists = pgTable(
  'watchlists',
  {
    id: serial('id').primaryKey(),
    /** Anonymous browser-scoped id; there are no user accounts in this app. */
    ownerKey: text('owner_key').notNull(),
    slug: text('slug'),
    chainId: text('chain_id'),
    address: text('address'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('watchlists_owner_idx').on(t.ownerKey),
    uniqueIndex('watchlists_owner_target_uq').on(t.ownerKey, t.slug, t.chainId, t.address),
  ],
);

export const alertRules = pgTable(
  'alert_rules',
  {
    id: serial('id').primaryKey(),
    ownerKey: text('owner_key').notNull(),
    kind: text('kind').notNull(),
    /** Threshold semantics depend on `kind`; see src/alerts/engine.ts. */
    threshold: doublePrecision('threshold'),
    slug: text('slug'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('alert_rules_owner_idx').on(t.ownerKey)],
);

export const alerts = pgTable(
  'alerts',
  {
    id: serial('id').primaryKey(),
    ruleId: integer('rule_id'),
    ownerKey: text('owner_key'),
    slug: text('slug'),
    kind: text('kind').notNull(),
    severity: text('severity').notNull().default('info'),
    message: text('message').notNull(),
    payload: jsonb('payload').$type<unknown>(),
    firedAt: timestamp('fired_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('alerts_fired_idx').on(t.firedAt),
    index('alerts_slug_idx').on(t.slug),
    uniqueIndex('alerts_dedupe_uq').on(t.slug, t.kind, t.firedAt),
  ],
);

export const providerHealth = pgTable(
  'provider_health',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    configured: boolean('configured').notNull().default(false),
    calls: integer('calls').notNull().default(0),
    failures: integer('failures').notNull().default(0),
    rateLimited: integer('rate_limited').notNull().default(0),
    latencyMs: doublePrecision('latency_ms'),
    lastError: text('last_error'),
    lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('provider_health_status_idx').on(t.status)],
);

export const feedEvents = pgTable(
  'feed_events',
  {
    id: serial('id').primaryKey(),
    kind: text('kind').notNull(),
    slug: text('slug'),
    phrase: text('phrase'),
    message: text('message').notNull(),
    severity: text('severity').notNull().default('info'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('feed_events_at_idx').on(t.at), index('feed_events_slug_idx').on(t.slug)],
);

export const scanRuns = pgTable(
  'scan_runs',
  {
    id: serial('id').primaryKey(),
    phase: text('phase').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ok: boolean('ok'),
    stats: jsonb('stats').$type<unknown>(),
    error: text('error'),
  },
  (t) => [index('scan_runs_started_idx').on(t.startedAt)],
);
