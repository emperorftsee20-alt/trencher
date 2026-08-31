/**
 * Normalized domain types. Every provider adapter maps its own wire format into
 * these; nothing downstream (scoring, alerts, UI) may import a provider type.
 */

export const CHAIN_IDS = ['solana', 'base', 'robinhood'] as const;
export type ChainId = (typeof CHAIN_IDS)[number];

export interface ChainInfo {
  id: ChainId;
  label: string;
  kind: 'evm' | 'svm';
  /** EVM numeric chain id; undefined for Solana. */
  evmChainId?: number;
  /** Slug used by DexScreener (`chainId`) and GeckoTerminal (`network`). */
  dexscreenerId: string;
  geckoterminalId: string;
  nativeSymbol: string;
  explorer: string;
}

export interface NormalizedToken {
  chain: ChainId;
  /** Checksum-insensitive: always stored lowercase for EVM, base58 as-is for SVM. */
  address: string;
  symbol: string;
  name: string;
  decimals?: number;
  imageUrl?: string;
  websites?: string[];
  socials?: { type: string; url: string }[];
  /** ms epoch of first observed pool creation, when a provider reports it. */
  createdAt?: number;
}

export interface NormalizedMarket {
  chain: ChainId;
  /** DEX identifier as reported by the source, e.g. `raydium`, `aerodrome`. */
  dex: string;
  pairAddress: string;
  baseToken: NormalizedToken;
  quoteSymbol: string;
  priceUsd?: number;
  liquidityUsd?: number;
  fdvUsd?: number;
  marketCapUsd?: number;
  volume5m?: number;
  volume1h?: number;
  volume6h?: number;
  volume24h?: number;
  priceChange5m?: number;
  priceChange1h?: number;
  priceChange6h?: number;
  priceChange24h?: number;
  buys5m?: number;
  sells5m?: number;
  buys1h?: number;
  sells1h?: number;
  /** ms epoch when the pool was created, when known. */
  pairCreatedAt?: number;
  /** Which adapter produced this row — surfaced in the UI per metric. */
  source: string;
  url?: string;
  timestamp: number;
}

/** A cultural trend candidate, before any verification. */
export interface TrendCandidate {
  /** Canonical lowercase slug derived from `phrase`. */
  slug: string;
  phrase: string;
  description: string;
  origin?: string;
  exampleUsage?: string;
  /** Free-text recency claim from the researcher, e.g. "last 3 hours". */
  recency?: string;
  communities: string[];
  growthEvidence?: string;
  cryptoDiscussionClaim?: boolean;
  tokenPromotionClaim?: boolean;
  /** Extra spellings/hashtags/nicknames to search for. */
  aliases: string[];
  /** Which research provider proposed it. */
  researcher: string;
  citations: string[];
  discoveredAt: number;
}

export const COMMUNITY_CATEGORIES = [
  'memes',
  'gaming',
  'sports',
  'entertainment',
  'music',
  'creators',
  'finance',
  'tech',
  'news',
  'lifestyle',
  'regional',
  'crypto',
] as const;
export type CommunityCategory = (typeof COMMUNITY_CATEGORIES)[number];

/** Output of the X-data verification step. Absent when X is NOT_CONFIGURED. */
export interface SocialMeasurement {
  window: '1h' | '3h' | '6h' | '12h' | '24h';
  posts: number;
  uniqueAuthors: number;
  engagement: number;
  /** Posts that read as token promotion rather than culture. */
  cryptoPosts: number;
  organicPosts: number;
  /** Distinct crypto-native authors seen. */
  cryptoAuthors: number;
  /** Per-category post counts, used for the spread score. */
  communityCounts: Partial<Record<CommunityCategory, number>>;
  /** ms epoch of the oldest and newest matched post. */
  firstPostAt?: number;
  lastPostAt?: number;
  measuredAt: number;
  source: string;
}

export interface TokenMatch {
  token: NormalizedToken;
  markets: NormalizedMarket[];
  /** 0..1 entity-resolution confidence that this token represents the trend. */
  confidence: number;
  /** Human-readable reasons, shown in the UI. */
  reasons: string[];
  totalLiquidityUsd: number;
  totalVolume1h: number;
  totalVolume24h: number;
  buys1h: number;
  sells1h: number;
  ageMs?: number;
  dexCount: number;
}

export type TrendStage =
  | 'DISCOVERY'
  | 'EMERGING'
  | 'CRYPTO_ENTERING'
  | 'TOKENIZED'
  | 'TRADING'
  | 'SATURATED';

export interface ScoreBreakdown {
  /** Component key -> { raw 0..100, weight, contribution }. */
  components: Record<string, { raw: number; weight: number; points: number }>;
  total: number;
  /** Components that could not be computed because a provider was unavailable. */
  unavailable: string[];
}

export interface TrendTimeline {
  trendDetectedAt: number;
  firstSocialSignalAt?: number;
  firstCryptoSignalAt?: number;
  firstTokenDetectedAt?: number;
  firstLiquidityAt?: number;
  firstVolumeSpikeAt?: number;
  /** ms from first social signal to first crypto signal. */
  socialToCryptoLagMs?: number;
  firstTokenizedChain?: ChainId;
}

export interface EvaluatedTrend {
  slug: string;
  phrase: string;
  description: string;
  aliases: string[];
  researcher: string;
  citations: string[];
  communities: string[];
  stage: TrendStage;
  measurement?: SocialMeasurement;
  /** Previous measurement used for velocity, when history exists. */
  previousMeasurement?: SocialMeasurement;
  socialVelocityPct?: number;
  authorVelocityPct?: number;
  engagementVelocityPct?: number;
  communitySpread: { score: number; categories: Partial<Record<CommunityCategory, number>> };
  organicity: { organicPct?: number; contaminationPct?: number };
  cryptoAwareness: { score?: number; tokenCount: number; cryptoPostPct?: number };
  tokens: TokenMatch[];
  timeline: TrendTimeline;
  earlyScore: ScoreBreakdown;
  onchainConfirmation: {
    label: 'STRONG' | 'MODERATE' | 'WEAK' | 'NONE' | 'UNKNOWN';
    socialPct?: number;
    volumePct?: number;
    liquidityPct?: number;
    traderPct?: number;
  };
  updatedAt: number;
}

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';

export interface RiskSignal {
  key: string;
  label: string;
  level: RiskLevel;
  detail: string;
}

export interface RiskReport {
  chain: ChainId;
  address: string;
  signals: RiskSignal[];
  /** Never "safe" — the worst observed signal level. */
  overall: RiskLevel;
  checkedAt: number;
}

export interface ArbitrageSignal {
  chain: ChainId;
  symbol: string;
  address: string;
  cheapDex: string;
  cheapPriceUsd: number;
  richDex: string;
  richPriceUsd: number;
  spreadPct: number;
  /** min(liquidity) across the two venues — the real constraint on size. */
  limitingLiquidityUsd: number;
  /** Spread minus estimated round-trip fees and price impact. Can be negative. */
  netEdgePct: number;
  note: string;
}

export interface FeedEvent {
  id: string;
  at: number;
  kind:
    | 'trend_detected'
    | 'trend_accelerating'
    | 'community_spread'
    | 'crypto_awareness'
    | 'token_detected'
    | 'liquidity'
    | 'saturated'
    | 'provider';
  slug?: string;
  phrase?: string;
  message: string;
  severity: 'info' | 'notable' | 'alert';
}
