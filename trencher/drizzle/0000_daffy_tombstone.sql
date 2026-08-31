CREATE TABLE "alert_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_key" text NOT NULL,
	"kind" text NOT NULL,
	"threshold" double precision,
	"slug" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"rule_id" integer,
	"owner_key" text,
	"slug" text,
	"kind" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"message" text NOT NULL,
	"payload" jsonb,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chains" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"evm_chain_id" integer,
	"native_symbol" text NOT NULL,
	"explorer" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crypto_awareness" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"score" double precision,
	"crypto_post_pct" double precision,
	"token_count" integer DEFAULT 0 NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dexes" (
	"id" serial PRIMARY KEY NOT NULL,
	"chain_id" text NOT NULL,
	"dex_id" text NOT NULL,
	"label" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feed_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"slug" text,
	"phrase" text,
	"message" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"chain_id" text NOT NULL,
	"address" text NOT NULL,
	"dex_id" text NOT NULL,
	"pair_address" text NOT NULL,
	"price_usd" double precision,
	"liquidity_usd" double precision,
	"volume_5m" double precision,
	"volume_1h" double precision,
	"volume_24h" double precision,
	"buys_5m" integer,
	"sells_5m" integer,
	"buys_1h" integer,
	"sells_1h" integer,
	"market_cap_usd" double precision,
	"source" text NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pools" (
	"id" serial PRIMARY KEY NOT NULL,
	"chain_id" text NOT NULL,
	"dex_id" text NOT NULL,
	"pair_address" text NOT NULL,
	"base_address" text NOT NULL,
	"quote_symbol" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_health" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"configured" boolean DEFAULT false NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"rate_limited" integer DEFAULT 0 NOT NULL,
	"latency_ms" double precision,
	"last_error" text,
	"last_ok_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"phase" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"ok" boolean,
	"stats" jsonb,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "social_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"window" text NOT NULL,
	"posts" integer DEFAULT 0 NOT NULL,
	"unique_authors" integer DEFAULT 0 NOT NULL,
	"engagement" bigint DEFAULT 0 NOT NULL,
	"organic_posts" integer DEFAULT 0 NOT NULL,
	"crypto_posts" integer DEFAULT 0 NOT NULL,
	"crypto_authors" integer DEFAULT 0 NOT NULL,
	"community_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_trends" (
	"slug" text PRIMARY KEY NOT NULL,
	"phrase" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"origin" text,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"communities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"researcher" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stage" text DEFAULT 'DISCOVERY' NOT NULL,
	"early_score" double precision,
	"early_score_breakdown" jsonb,
	"social_velocity_pct" double precision,
	"community_spread" double precision,
	"organic_pct" double precision,
	"contamination_pct" double precision,
	"crypto_awareness" double precision,
	"token_count" integer DEFAULT 0 NOT NULL,
	"trend_detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_social_signal_at" timestamp with time zone,
	"first_crypto_signal_at" timestamp with time zone,
	"first_token_detected_at" timestamp with time zone,
	"first_liquidity_at" timestamp with time zone,
	"first_volume_spike_at" timestamp with time zone,
	"first_tokenized_chain" text,
	"archived" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_candidates" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"chain_id" text NOT NULL,
	"address" text NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"confidence" double precision NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"liquidity_usd" double precision,
	"volume_1h" double precision,
	"volume_24h" double precision,
	"dex_count" integer DEFAULT 0 NOT NULL,
	"pair_created_at" timestamp with time zone,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"chain_id" text NOT NULL,
	"address" text NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"decimals" integer,
	"image_url" text,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trend_communities" (
	"slug" text NOT NULL,
	"category" text NOT NULL,
	"posts" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trend_communities_slug_category_pk" PRIMARY KEY("slug","category")
);
--> statement-breakpoint
CREATE TABLE "trend_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"early_score" double precision,
	"trend_score" double precision,
	"stage" text NOT NULL,
	"breakdown" jsonb,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlists" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_key" text NOT NULL,
	"slug" text,
	"chain_id" text,
	"address" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "alert_rules_owner_idx" ON "alert_rules" USING btree ("owner_key");--> statement-breakpoint
CREATE INDEX "alerts_fired_idx" ON "alerts" USING btree ("fired_at");--> statement-breakpoint
CREATE INDEX "alerts_slug_idx" ON "alerts" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_dedupe_uq" ON "alerts" USING btree ("slug","kind","fired_at");--> statement-breakpoint
CREATE INDEX "crypto_awareness_slug_time_idx" ON "crypto_awareness" USING btree ("slug","captured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "dexes_chain_dex_uq" ON "dexes" USING btree ("chain_id","dex_id");--> statement-breakpoint
CREATE INDEX "feed_events_at_idx" ON "feed_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "feed_events_slug_idx" ON "feed_events" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "market_snapshots_token_time_idx" ON "market_snapshots" USING btree ("chain_id","address","captured_at");--> statement-breakpoint
CREATE INDEX "market_snapshots_time_idx" ON "market_snapshots" USING btree ("captured_at");--> statement-breakpoint
CREATE INDEX "market_snapshots_liquidity_idx" ON "market_snapshots" USING btree ("liquidity_usd");--> statement-breakpoint
CREATE INDEX "market_snapshots_volume_idx" ON "market_snapshots" USING btree ("volume_24h");--> statement-breakpoint
CREATE UNIQUE INDEX "pools_chain_pair_uq" ON "pools" USING btree ("chain_id","pair_address");--> statement-breakpoint
CREATE INDEX "pools_base_idx" ON "pools" USING btree ("chain_id","base_address");--> statement-breakpoint
CREATE INDEX "provider_health_status_idx" ON "provider_health" USING btree ("status");--> statement-breakpoint
CREATE INDEX "scan_runs_started_idx" ON "scan_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "social_snapshots_slug_time_idx" ON "social_snapshots" USING btree ("slug","captured_at");--> statement-breakpoint
CREATE INDEX "social_snapshots_time_idx" ON "social_snapshots" USING btree ("captured_at");--> statement-breakpoint
CREATE INDEX "social_trends_early_score_idx" ON "social_trends" USING btree ("early_score");--> statement-breakpoint
CREATE INDEX "social_trends_stage_idx" ON "social_trends" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "social_trends_updated_idx" ON "social_trends" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "social_trends_detected_idx" ON "social_trends" USING btree ("trend_detected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "token_candidates_uq" ON "token_candidates" USING btree ("slug","chain_id","address");--> statement-breakpoint
CREATE INDEX "token_candidates_slug_idx" ON "token_candidates" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "token_candidates_conf_idx" ON "token_candidates" USING btree ("confidence");--> statement-breakpoint
CREATE INDEX "token_candidates_liquidity_idx" ON "token_candidates" USING btree ("liquidity_usd");--> statement-breakpoint
CREATE UNIQUE INDEX "tokens_chain_address_uq" ON "tokens" USING btree ("chain_id","address");--> statement-breakpoint
CREATE INDEX "tokens_symbol_idx" ON "tokens" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX "tokens_chain_idx" ON "tokens" USING btree ("chain_id");--> statement-breakpoint
CREATE INDEX "trend_scores_slug_time_idx" ON "trend_scores" USING btree ("slug","captured_at");--> statement-breakpoint
CREATE INDEX "trend_scores_score_idx" ON "trend_scores" USING btree ("early_score");--> statement-breakpoint
CREATE INDEX "trend_scores_time_idx" ON "trend_scores" USING btree ("captured_at");--> statement-breakpoint
CREATE INDEX "watchlists_owner_idx" ON "watchlists" USING btree ("owner_key");--> statement-breakpoint
CREATE UNIQUE INDEX "watchlists_owner_target_uq" ON "watchlists" USING btree ("owner_key","slug","chain_id","address");