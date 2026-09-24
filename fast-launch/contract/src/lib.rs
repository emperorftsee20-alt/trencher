// FastLaunch router — pump.fun-style bonding-curve engine.
//
// The router HOLDS each launch's on-curve token supply and trades it against a constant-product
// virtual-reserve curve (see `curve.rs`). No external DEX is in the buy/sell path, so delivery is
// a single atomic ft_transfer of tokens the router already owns — the exact amount is known
// in-call. This replaces the earlier "route the buy through a pre-seeded DCL pool" design, whose
// delivery leg could not know amount_out, raced on balance-diff, and could strand a buyer's wNEAR.
//
// Launch lifecycle:
//   register_launch → Seeding → (seed supply, optional dev buy ≤4%) → go_live → Live → Graduated
//     → seed_pool → Pooled
//   * Seeding: the on-curve supply is deposited into the router (ft_transfer_call, msg "seed");
//     the creator may take an optional pre-launch dev buy, capped on-chain at 4% of supply.
//   * Live: public buys (wNEAR in → tokens out) and sells (tokens in → wNEAR out) run the curve.
//   * Graduated: once real_near hits the launch's threshold, anyone may `graduate` to permanently
//     close the curve; the leftover tokens + real wNEAR stay held by the router as the earmarked
//     pool seed. `graduate` moves NO funds — it only closes the curve.
//   * Pooled: the owner-operated `seed_pool` migrates the leftover tokens into a permanent LOCKED
//     single-sided Rhea/Ref DCL position (LP NFT held by the router, which has no remove path).
//     The DCL ABI is verified against the live contract; deposit sizes need a testnet dry-run.
//
// Fees (LOCKED): a flat 1% trading fee is skimmed on every buy and sell, split 90/10 — 90% to the
// launch pool (creator/buyback/holder by the launch's immutable FeeSplit) and 10% to the protocol.
// Payouts use a zero-then-restore-on-failure callback so a failed delivery never charges the fee,
// drains the curve, or strands funds. The virtual ("shadow") reserve only anchors price and is
// never withdrawable: a sell can never pay out more real wNEAR than buyers actually put in. All
// fee/curve bookkeeping is in wNEAR yocto. 24h volume + fees are derived off-chain from the
// structured buy/sell/claim events + the per-launch cumulative counters.
use near_sdk::json_types::U128;
use near_sdk::serde_json::json;
use near_sdk::store::IterableMap;
use near_sdk::{
    env, near, require, AccountId, BorshStorageKey, Gas, NearToken, PanicOnDefault, Promise,
    PromiseError, PromiseOrValue,
};

mod curve;

pub type TokenId = AccountId;

/// wNEAR (testnet). The trading fee is always charged in wNEAR on both sides.
const WNEAR: &str = "wrap.testnet";
/// Flat trading fee in basis points. 100 = 1%.
const FEE_BPS: u128 = 100;
/// Dev/creator pre-launch buy cap, in bps of the on-curve supply. 400 = 4% (anti-rug).
const DEV_BUY_CAP_BPS: u128 = 400;
/// Gas for a single ft_transfer payout leg (wNEAR to a seller, or the launch token to a buyer).
const GAS_FOR_FT_TRANSFER: Gas = Gas::from_tgas(15);
/// Gas for a delivery-resolution callback (rolls the curve back if the payout/delivery failed).
const GAS_FOR_DELIVER_CB: Gas = Gas::from_tgas(15);
/// Gas for the claim resolution callback (restores the accrual if the payout failed).
const GAS_FOR_CLAIM_CB: Gas = Gas::from_tgas(15);

// ---- Rhea/Ref DCL (discretized concentrated liquidity) — graduation pool seeding ----
// ABI verified 2026-09-23 against the LIVE deployed contract dclv2.ref-labs.near (v2.3.13), by
// reading its WASM exports + probing arg names/types via read-only calls:
//   create_pool(token_a: AccountId, token_b: AccountId, fee: u32, init_point: i32)
//   add_liquidity(pool_id: String, left_point: i32, right_point: i32,
//                 amount_x: U128, amount_y: U128, min_amount_x: U128, min_amount_y: U128) -> lpt_id
//   pool_id string == "{token_x}|{token_y}|{fee}"; storage_balance_bounds.min == 0.5 NEAR.
// Tokens enter DCL via NEP-141 ft_transfer_call (empty msg == plain deposit to the caller's DCL
// internal balance); add_liquidity then draws from that balance and mints an LP position NFT to
// the caller. The router keeps that NFT and exposes NO remove/transfer path → liquidity is locked.
/// DCL contract (testnet id; mainnet is dclv2.ref-labs.near). USD/DEX-agnostic elsewhere in code.
const DCL: &str = "dclv2.ref-dev.testnet";
/// DCL fee tier for the graduated pool. 2000 == 0.2% (point_delta 40) — a live-confirmed tier.
const DCL_FEE: u32 = 2000;
/// Point spacing for DCL_FEE. Every init/left/right point must be a multiple of this.
const DCL_POINT_DELTA: i32 = 40;
/// NEAR to register the router on DCL (NEP-145 min from storage_balance_bounds = 0.5 NEAR).
const DCL_STORAGE_DEPOSIT: NearToken = NearToken::from_yoctonear(500_000_000_000_000_000_000_000);
/// NEAR attached to create_pool (pool storage; DCL refunds excess). Conservative — verify on testnet.
const DCL_CREATE_POOL_DEPOSIT: NearToken = NearToken::from_yoctonear(100_000_000_000_000_000_000_000);
/// NEAR attached to add_liquidity (LP-NFT position storage; DCL refunds excess). Verify on testnet.
const DCL_ADD_LIQUIDITY_DEPOSIT: NearToken = NearToken::from_yoctonear(100_000_000_000_000_000_000_000);
/// Gas for each leg of the pool-seeding saga (sequential .then chain, must sum well under 300 TGas).
const GAS_FOR_DCL_STORAGE: Gas = Gas::from_tgas(10);
const GAS_FOR_DCL_CREATE_POOL: Gas = Gas::from_tgas(30);
const GAS_FOR_DCL_DEPOSIT: Gas = Gas::from_tgas(60);
const GAS_FOR_DCL_ADD_LIQUIDITY: Gas = Gas::from_tgas(80);
const GAS_FOR_POOL_SEEDED_CB: Gas = Gas::from_tgas(20);

/// Community links the creator enters at launch. Any leg may be unset.
#[near(serializers = [borsh, json])]
#[derive(Clone, Default)]
pub struct Socials {
    pub x: Option<String>,
    pub telegram: Option<String>,
    pub discord: Option<String>,
    pub website: Option<String>,
}

/// Split of the creator's 90% pool. creator_bps + buyback_bps + holder_bps == 10000.
/// Set ONCE at launch and immutable thereafter — buyers can trust it.
#[near(serializers = [borsh, json])]
#[derive(Clone)]
pub struct FeeSplit {
    pub creator_bps: u16,
    pub buyback_bps: u16,
    pub holder_bps: u16,
}

/// Booked-but-unspent fees for one launch, in wNEAR yocto. The 90% pool cut of every buy is
/// split here by the launch's immutable FeeSplit. `creator` is claimable as cash (1C);
/// `buyback` funds buyback&burn (1D); `holder` funds holder rewards (1E).
#[near(serializers = [borsh, json])]
#[derive(Clone)]
pub struct Accrual {
    pub creator: U128,
    pub buyback: U128,
    pub holder: U128,
}

impl Accrual {
    fn zero() -> Self {
        Self { creator: U128(0), buyback: U128(0), holder: U128(0) }
    }
}

/// Launch tier. Sets the starting virtual reserve + launch price (Express > Economy) and which
/// featured surface the token shows on. The wNEAR value of each tier's virtual reserve is passed
/// in at registration (the contract stays USD-agnostic); Economy ≈ $4k, Express ≈ $10k.
#[near(serializers = [borsh, json])]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tier {
    Economy,
    Express,
}

/// Where a launch is in its lifecycle. Trading is only open in `Live`.
#[near(serializers = [borsh, json])]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    /// Registered; supply being deposited + optional pre-launch dev buy. Public trading closed.
    Seeding,
    /// Public buys and sells run the curve.
    Live,
    /// Threshold reached — the curve is permanently closed (no more buys/sells). The leftover
    /// on-curve tokens + all accumulated real wNEAR are held by the router, earmarked as the seed
    /// for the permanent locked DCL pool. Awaiting `seed_pool` (the DCL migration step).
    Graduated,
    /// The DCL pool-seeding saga (storage_deposit → create_pool → deposit → add_liquidity) is in
    /// flight. Acts as a re-entry lock; `on_pool_seeded` moves this to `Pooled` on success or back
    /// to `Graduated` (retryable) on failure.
    Pooling,
    /// Liquidity seeded: the launch's leftover tokens are a locked single-sided DCL position (LP
    /// NFT held by the router, which exposes no remove/transfer path). Terminal.
    Pooled,
}

#[near(serializers = [borsh, json])]
#[derive(Clone)]
pub struct LaunchInfo {
    pub token_id: TokenId,
    pub creator: AccountId,
    pub name: String,
    pub symbol: String,
    pub tier: Tier,
    pub phase: Phase,
    pub split: FeeSplit,
    pub socials: Socials,
    /// Virtual quote reserve in wNEAR yocto — the "shadow" liquidity that anchors the starting
    /// price + depth. Never real, never withdrawable.
    pub virtual_near: U128,
    /// Real wNEAR accumulated on the curve (buys add, sells remove), yocto. Sell payouts are
    /// capped by this: the virtual reserve is not real liquidity.
    pub real_near: U128,
    /// On-curve tokens still unsold (the curve's base reserve). Starts at the seeded supply.
    pub token_reserve: U128,
    /// Total token supply placed on the curve at seeding. Basis for the dev-buy cap + graduation.
    pub on_curve_supply: U128,
    /// Real-wNEAR threshold that opens graduation. Once `real_near` >= this, anyone may call
    /// `graduate` to permanently close the curve and migrate to the locked DCL pool. Tier-dependent
    /// (Express graduates higher than Economy), set once at registration.
    pub graduation_near: U128,
    /// Tokens the creator has taken via the pre-launch dev buy so far (≤ 4% of on_curve_supply).
    pub dev_bought: U128,
    /// Lifetime trading fees routed to this launch's pool, in wNEAR yocto.
    pub fees_collected: U128,
    /// Cumulative REAL wNEAR traded (gross buys + gross sells), yocto. 24h windows derived
    /// off-chain — never counts the virtual/shadow reserve.
    pub volume: U128,
    pub created_at: u64,
}

/// Buy intent the router expects in the `msg` of a wNEAR `ft_transfer_call`. `dev_buy` marks the
/// creator's pre-launch buy (Seeding phase, cap-checked); a normal buy leaves it false.
#[near(serializers = [json])]
pub struct WnearMsg {
    pub token_id: TokenId,
    pub min_out: U128,
    pub dev_buy: bool,
}

/// Intent the router expects in the `msg` of a launch-token `ft_transfer_call`. `action` is
/// "seed" (deposit the on-curve supply, Seeding phase) or "sell" (sell tokens back for wNEAR).
#[near(serializers = [json])]
pub struct TokenMsg {
    pub action: String,
    pub min_out: U128,
}

#[near(serializers = [borsh])]
#[derive(BorshStorageKey)]
enum StorageKey {
    Launches,
    Accruals,
}

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Contract {
    /// Protocol owner (treasury / admin).
    pub owner_id: AccountId,
    /// Flat protocol cut of the 1% trading fee, in bps. 1000 = 10% (the "90/10").
    pub protocol_bps: u16,
    /// Protocol's accrued share of trading fees (wNEAR yocto), claimable by the owner.
    pub protocol_fees: U128,
    pub launches: IterableMap<TokenId, LaunchInfo>,
    /// Per-launch booked-but-unspent fees, split into creator/buyback/holder buckets.
    pub accruals: IterableMap<TokenId, Accrual>,
}

/// Emit a structured NEP-297-style event log. The off-chain read model derives 24h volume and
/// 24h fees claimed from these `buy`/`sell`/`claim` events (real amounts only, never the virtual
/// reserve), alongside the per-launch cumulative counters.
fn emit(event: &str, data: near_sdk::serde_json::Value) {
    env::log_str(
        &json!({ "standard": "fastlaunch", "version": "1.0.0", "event": event, "data": data })
            .to_string(),
    );
}

#[near]
impl Contract {
    #[init]
    pub fn new(owner_id: AccountId) -> Self {
        Self {
            owner_id,
            protocol_bps: 1000,
            protocol_fees: U128(0),
            launches: IterableMap::new(StorageKey::Launches),
            accruals: IterableMap::new(StorageKey::Accruals),
        }
    }

    /// Record a launch's immutable parameters. **Owner-gated:** only the protocol owner (the
    /// launch orchestrator) may register, so nobody can squat a `token_id` and assign themselves
    /// as `creator` to siphon its routed fees. The fee split, tier, virtual reserve and on-curve
    /// supply are fixed here and can never be changed — there is deliberately no setter. A token
    /// can only be registered once. The launch opens in `Seeding`: the supply must still be
    /// deposited (msg "seed") and `go_live` called before public trading. `graduation_near` is the
    /// real-wNEAR threshold that later unlocks `graduate` (tier-dependent).
    pub fn register_launch(
        &mut self,
        token_id: TokenId,
        creator: AccountId,
        name: String,
        symbol: String,
        tier: Tier,
        virtual_near: U128,
        on_curve_supply: U128,
        graduation_near: U128,
        creator_bps: u16,
        buyback_bps: u16,
        holder_bps: u16,
        socials: Option<Socials>,
    ) {
        require!(
            env::predecessor_account_id() == self.owner_id,
            "only the owner can register launches"
        );
        assert!(
            !self.launches.contains_key(&token_id),
            "launch already registered"
        );
        assert_eq!(
            creator_bps as u32 + buyback_bps as u32 + holder_bps as u32,
            10_000,
            "fee split must total 100%"
        );
        require!(virtual_near.0 > 0, "virtual reserve must be positive");
        require!(on_curve_supply.0 > 0, "on-curve supply must be positive");
        require!(graduation_near.0 > 0, "graduation threshold must be positive");
        let info = LaunchInfo {
            token_id: token_id.clone(),
            creator,
            name,
            symbol,
            tier,
            phase: Phase::Seeding,
            split: FeeSplit { creator_bps, buyback_bps, holder_bps },
            socials: socials.unwrap_or_default(),
            virtual_near,
            real_near: U128(0),
            token_reserve: U128(0),
            on_curve_supply,
            graduation_near,
            dev_bought: U128(0),
            fees_collected: U128(0),
            volume: U128(0),
            created_at: env::block_timestamp(),
        };
        self.launches.insert(token_id, info);
    }

    /// Open public trading once the curve is seeded. Owner or creator only; Seeding → Live.
    pub fn go_live(&mut self, token_id: TokenId) {
        let info = self.launches.get(&token_id).expect("unknown launch token");
        let caller = env::predecessor_account_id();
        require!(
            caller == self.owner_id || caller == info.creator,
            "only owner or creator can open trading"
        );
        require!(info.phase == Phase::Seeding, "launch is not in the seeding phase");
        require!(info.token_reserve.0 > 0, "seed the on-curve supply first");
        let launch = self.launches.get_mut(&token_id).unwrap();
        launch.phase = Phase::Live;
        emit("go_live", json!({ "token_id": token_id }));
    }

    // ---------- graduation (stage 1F) ----------

    /// Permanently close a sold-through curve. **Permissionless once the threshold is met:** any
    /// caller may trigger it the moment `real_near` reaches the launch's `graduation_near` (the
    /// frontend/indexer normally fires it) — the threshold gate is the only guard, so it can never
    /// close a curve that hasn't hit its target. Live → Graduated freezes all buys/sells (both
    /// require `Live`). The leftover on-curve tokens + all accumulated real wNEAR stay held by the
    /// router as the earmarked seed for the permanent locked DCL pool, and are reported in the
    /// `graduate` event as `pool_tokens` / `pool_near`.
    ///
    /// NOTE: `graduate` only closes the curve — it does NOT move any funds. The permanent locked
    /// DCL pool is seeded by the separate owner-operated `seed_pool` step (needs off-chain-computed
    /// price points), so the trustless, permissionless threshold-close is never coupled to the
    /// fund-moving migration. Funds remain safe in the router until `seed_pool` succeeds.
    pub fn graduate(&mut self, token_id: TokenId) -> LaunchInfo {
        let info = self.launches.get(&token_id).expect("unknown launch token").clone();
        require!(info.phase == Phase::Live, "launch is not live");
        require!(
            info.real_near.0 >= info.graduation_near.0,
            "graduation threshold not reached"
        );
        let launch = self.launches.get_mut(&token_id).unwrap();
        launch.phase = Phase::Graduated;
        emit(
            "graduate",
            json!({ "token_id": token_id, "pool_near": launch.real_near,
                    "pool_tokens": launch.token_reserve, "on_curve_supply": launch.on_curve_supply }),
        );
        self.launches.get(&token_id).unwrap().clone()
    }

    /// Migrate a graduated launch's leftover tokens into a permanent, LOCKED single-sided DCL
    /// position. Owner-operated (it needs off-chain-computed price points and sets the pool's
    /// permanent initial price), but trust-minimized: the LP position NFT is minted to the router,
    /// which exposes NO remove/transfer path, so the liquidity can never be pulled by anyone.
    ///
    /// Single-sided per design — the entire remaining on-curve token supply is placed as the launch
    /// token, with 0 wNEAR. DCL canonicalizes the pair so `token_x` is the lexicographically smaller
    /// account id; the launch token is `token_x` when it sorts below wNEAR (range strictly ABOVE
    /// spot) or `token_y` when it sorts above (range strictly BELOW spot). Either way the position is
    /// 100% launch token and the accumulated real wNEAR stays with the router. The three points are
    /// computed off-chain from the emitted graduation price (avoids on-chain float/log) and validated
    /// here: each aligned to the fee tier's `point_delta`, and ordered for the correct single side.
    ///
    /// Fires the saga: storage_deposit (register router on DCL) → create_pool → ft_transfer_call
    /// (deposit the tokens to the router's DCL internal balance, empty msg) → add_liquidity.
    /// `on_pool_seeded` finalizes to `Pooled` on success or reverts to `Graduated` (retryable) on
    /// failure; any tokens parked in the DCL internal balance after a failed add are recoverable by
    /// the owner via DCL `withdraw_asset`.
    ///
    /// The ABI (method + param names) is verified against the live DCL, but the runtime deposit
    /// sizes and single-sided `add_liquidity` behavior MUST be dry-run against `dclv2.ref-dev.testnet`
    /// before mainnet — the attached deposits are conservative estimates (DCL refunds any excess).
    pub fn seed_pool(
        &mut self,
        token_id: TokenId,
        init_point: i32,
        left_point: i32,
        right_point: i32,
    ) -> Promise {
        require!(
            env::predecessor_account_id() == self.owner_id,
            "only the owner can seed the pool"
        );
        let info = self.launches.get(&token_id).expect("unknown launch token").clone();
        require!(
            info.phase == Phase::Graduated,
            "launch has not graduated (or is already pooling/pooled)"
        );
        let amount = info.token_reserve.0;
        require!(amount > 0, "no tokens left to seed");
        require!(
            init_point % DCL_POINT_DELTA == 0
                && left_point % DCL_POINT_DELTA == 0
                && right_point % DCL_POINT_DELTA == 0,
            "points must align to point_delta"
        );
        // DCL canonicalizes token order: token_x is the lexicographically smaller account id
        // (verified across every live pool). A single-sided all-token position therefore sits on a
        // different side of spot depending on whether the launch token sorts below or above wNEAR:
        //   launch == token_x (launch < wNEAR): range strictly ABOVE spot -> init <= left < right
        //   launch == token_y (launch > wNEAR): range strictly BELOW spot -> left < right <= init
        let launch_is_x = token_id.as_str() < WNEAR;
        if launch_is_x {
            require!(
                init_point <= left_point && left_point < right_point,
                "launch is token_x: need init_point <= left_point < right_point (range above spot)"
            );
        } else {
            require!(
                left_point < right_point && right_point <= init_point,
                "launch is token_y: need left_point < right_point <= init_point (range below spot)"
            );
        }

        let launch = self.launches.get_mut(&token_id).unwrap();
        launch.phase = Phase::Pooling;
        emit(
            "seed_pool",
            json!({ "token_id": token_id, "amount": U128(amount), "fee": DCL_FEE,
                    "init_point": init_point, "left_point": left_point, "right_point": right_point }),
        );

        let dcl: AccountId = DCL.parse().unwrap();
        // Canonical DCL order (token_x < token_y). The launch token sits on whichever side it sorts
        // to; the full launch-token reserve funds that side and the wNEAR side is 0 (single-sided).
        let (token_x, token_y) = if launch_is_x {
            (token_id.to_string(), WNEAR.to_string())
        } else {
            (WNEAR.to_string(), token_id.to_string())
        };
        let (amount_x, amount_y) = if launch_is_x {
            (U128(amount), U128(0))
        } else {
            (U128(0), U128(amount))
        };
        let pool_id = format!("{}|{}|{}", token_x, token_y, DCL_FEE);
        let storage = Promise::new(dcl.clone()).function_call(
            "storage_deposit".to_string(),
            json!({ "registration_only": true }).to_string().into_bytes(),
            DCL_STORAGE_DEPOSIT,
            GAS_FOR_DCL_STORAGE,
        );
        let create = Promise::new(dcl.clone()).function_call(
            "create_pool".to_string(),
            json!({ "token_a": token_x, "token_b": token_y, "fee": DCL_FEE, "init_point": init_point })
                .to_string()
                .into_bytes(),
            DCL_CREATE_POOL_DEPOSIT,
            GAS_FOR_DCL_CREATE_POOL,
        );
        // Deposit the tokens to the router's DCL internal balance (empty msg == plain deposit).
        let deposit = Promise::new(token_id.clone()).function_call(
            "ft_transfer_call".to_string(),
            json!({ "receiver_id": DCL, "amount": U128(amount), "msg": "" })
                .to_string()
                .into_bytes(),
            NearToken::from_yoctonear(1),
            GAS_FOR_DCL_DEPOSIT,
        );
        let add = Promise::new(dcl).function_call(
            "add_liquidity".to_string(),
            json!({ "pool_id": pool_id, "left_point": left_point, "right_point": right_point,
                    "amount_x": amount_x, "amount_y": amount_y,
                    "min_amount_x": U128(0), "min_amount_y": U128(0) })
                .to_string()
                .into_bytes(),
            DCL_ADD_LIQUIDITY_DEPOSIT,
            GAS_FOR_DCL_ADD_LIQUIDITY,
        );
        storage.then(create).then(deposit).then(add).then(
            Self::ext(env::current_account_id())
                .with_static_gas(GAS_FOR_POOL_SEEDED_CB)
                .on_pool_seeded(token_id, U128(amount)),
        )
    }

    /// Resolve the pool-seeding saga. On success the launch token now lives in a locked DCL
    /// position, so we mark the launch `Pooled` and clear the migrated tokens off the router's
    /// curve reserve. On failure we revert `Pooling → Graduated` so the owner can retry (the
    /// deposited tokens, if any, are recoverable via DCL `withdraw_asset`). `add_liquidity`'s
    /// return (the lpt id) is captured as a raw JSON value so any return shape resolves without
    /// panicking, and is echoed in the `pool_seeded` event for off-chain verification of the locked
    /// position.
    #[private]
    pub fn on_pool_seeded(
        &mut self,
        token_id: TokenId,
        amount: U128,
        #[callback_result] res: Result<near_sdk::serde_json::Value, PromiseError>,
    ) -> bool {
        match res {
            Ok(lpt) => {
                if let Some(l) = self.launches.get_mut(&token_id) {
                    l.phase = Phase::Pooled;
                    l.token_reserve = U128(l.token_reserve.0.saturating_sub(amount.0));
                }
                emit(
                    "pool_seeded",
                    json!({ "token_id": token_id, "amount": amount, "lpt": lpt }),
                );
                true
            }
            Err(_) => {
                if let Some(l) = self.launches.get_mut(&token_id) {
                    l.phase = Phase::Graduated;
                }
                emit("pool_seed_failed", json!({ "token_id": token_id }));
                false
            }
        }
    }


    // ---------- trading (stage 1B) ----------

    /// NEP-141 receiver hook — the single entry point for every curve interaction. The token that
    /// called it (the predecessor) selects the path: wNEAR in is a buy; a registered launch token
    /// in is either the one-time supply "seed" or a "sell". The returned promise resolves to the
    /// amount of the *incoming* token to refund the sender (wNEAR on a buy, launch token on a
    /// sell), so a failed delivery is always made whole and the curve is never left inconsistent.
    pub fn ft_on_transfer(
        &mut self,
        sender_id: AccountId,
        amount: U128,
        msg: String,
    ) -> PromiseOrValue<U128> {
        let token = env::predecessor_account_id();
        if token.as_str() == WNEAR {
            let m: WnearMsg = near_sdk::serde_json::from_str(&msg).expect("invalid buy msg");
            require!(self.launches.contains_key(&m.token_id), "unknown launch token");
            self.handle_buy(m.token_id, sender_id, amount, m.min_out.0, m.dev_buy)
        } else {
            require!(self.launches.contains_key(&token), "unknown launch token");
            let m: TokenMsg = near_sdk::serde_json::from_str(&msg).expect("invalid token msg");
            match m.action.as_str() {
                "seed" => self.handle_seed(token, sender_id, amount),
                "sell" => self.handle_sell(token, sender_id, amount, m.min_out.0),
                _ => env::panic_str("unknown token action"),
            }
        }
    }


    /// Deposit the on-curve token supply into the router (Seeding phase, one time). The launch
    /// token calls this via `ft_transfer_call` with msg `{"action":"seed"}`; only the creator or
    /// owner may seed, and the amount must equal the registered `on_curve_supply`. Accepts all
    /// (returns 0 to refund).
    fn handle_seed(
        &mut self,
        token_id: TokenId,
        sender_id: AccountId,
        amount: U128,
    ) -> PromiseOrValue<U128> {
        let info = self.launches.get(&token_id).unwrap();
        require!(info.phase == Phase::Seeding, "launch is not in the seeding phase");
        require!(
            sender_id == info.creator || sender_id == self.owner_id,
            "only creator or owner can seed the curve"
        );
        require!(info.token_reserve.0 == 0, "curve already seeded");
        require!(amount.0 == info.on_curve_supply.0, "seed must equal the on-curve supply");
        let launch = self.launches.get_mut(&token_id).unwrap();
        launch.token_reserve = amount;
        emit("seed", json!({ "token_id": token_id, "supply": amount }));
        PromiseOrValue::Value(U128(0))
    }

    /// Book one trade's 1% fee: 10% to the protocol, 90% to the launch pool, the pool cut split
    /// into the three immutable creator/buyback/holder accrual buckets (holder takes the rounding
    /// remainder so nothing leaks). Shared by buys and sells. Reversed exactly by `unbook_fee`.
    fn book_fee(&mut self, token_id: &TokenId, fee: u128) {
        let protocol_cut = fee * self.protocol_bps as u128 / 10_000;
        let pool_cut = fee - protocol_cut;
        self.protocol_fees = U128(self.protocol_fees.0 + protocol_cut);
        let split = self.launches.get(token_id).unwrap().split.clone();
        let launch = self.launches.get_mut(token_id).unwrap();
        launch.fees_collected = U128(launch.fees_collected.0 + pool_cut);
        let creator_part = pool_cut * split.creator_bps as u128 / 10_000;
        let buyback_part = pool_cut * split.buyback_bps as u128 / 10_000;
        let holder_part = pool_cut - creator_part - buyback_part;
        let mut accr = self.accruals.get(token_id).cloned().unwrap_or_else(Accrual::zero);
        accr.creator = U128(accr.creator.0 + creator_part);
        accr.buyback = U128(accr.buyback.0 + buyback_part);
        accr.holder = U128(accr.holder.0 + holder_part);
        self.accruals.insert(token_id.clone(), accr);
    }


    /// Execute a buy against the curve. Skims the 1% fee off the incoming wNEAR, prices the
    /// remainder on the constant-product curve, books the fee, advances the reserves, and delivers
    /// the tokens straight from the router's own supply. A normal buy needs `Live`; a `dev_buy`
    /// needs `Seeding` + the creator, and is capped so cumulative dev tokens never exceed 4% of
    /// supply. If the curve can't fill the buy (too little out, below `min_out`, over the cap),
    /// the whole wNEAR is refunded synchronously with no state change.
    fn handle_buy(
        &mut self,
        token_id: TokenId,
        buyer: AccountId,
        amount: U128,
        min_out: u128,
        is_dev: bool,
    ) -> PromiseOrValue<U128> {
        let info = self.launches.get(&token_id).unwrap().clone();
        if is_dev {
            require!(info.phase == Phase::Seeding, "dev buy is only allowed before launch");
            require!(buyer == info.creator, "only the creator can dev buy");
        } else {
            require!(info.phase == Phase::Live, "trading is not live");
        }
        require!(info.token_reserve.0 > 0, "curve is not seeded");

        let amount_in = amount.0;
        let fee = amount_in * FEE_BPS / 10_000;
        let near_in = amount_in - fee;
        let current_near = info.virtual_near.0 + info.real_near.0;
        let out = curve::tokens_out(info.token_reserve.0, current_near, near_in);
        // Reject (full refund, no state change) if the curve can't fill it or slippage guard trips.
        if out == 0 || out < min_out || out > info.token_reserve.0 {
            return PromiseOrValue::Value(amount);
        }
        if is_dev {
            let cap = info.on_curve_supply.0 * DEV_BUY_CAP_BPS / 10_000;
            if info.dev_bought.0 + out > cap {
                return PromiseOrValue::Value(amount); // would breach the 4% anti-rug cap
            }
        }

        // Optimistic state: book the fee and advance the reserves, then deliver. `on_buy_deliver`
        // rolls all of this back and refunds the wNEAR if the token transfer fails.
        self.book_fee(&token_id, fee);
        let launch = self.launches.get_mut(&token_id).unwrap();
        launch.real_near = U128(launch.real_near.0 + near_in);
        launch.token_reserve = U128(launch.token_reserve.0 - out);
        launch.volume = U128(launch.volume.0 + amount_in);
        if is_dev {
            launch.dev_bought = U128(launch.dev_bought.0 + out);
        }
        emit(
            "buy",
            json!({ "token_id": token_id, "buyer": buyer, "near_in": U128(near_in),
                    "tokens_out": U128(out), "fee": U128(fee), "dev": is_dev,
                    "real_near": launch.real_near, "token_reserve": launch.token_reserve }),
        );

        let deliver = Self::ft_transfer_token(&token_id, &buyer, out);
        PromiseOrValue::Promise(deliver.then(
            Self::ext(env::current_account_id())
                .with_static_gas(GAS_FOR_DELIVER_CB)
                .on_buy_deliver(token_id, amount, U128(near_in), U128(out), U128(fee), is_dev),
        ))
    }


    /// Resolve token delivery for a buy. On success the buyer has the tokens, so we keep the wNEAR
    /// (refund 0) and the fee stays booked. On failure (e.g. the buyer isn't storage-registered on
    /// the token) we roll the curve back and refund the buyer's full wNEAR — a failed buy is never
    /// charged and never strands funds. Saturating math is defensive; nothing spends this state
    /// between the buy and its callback within one receipt chain.
    #[private]
    pub fn on_buy_deliver(
        &mut self,
        token_id: TokenId,
        amount: U128,
        near_in: U128,
        tokens_out: U128,
        fee: U128,
        is_dev: bool,
        #[callback_result] res: Result<(), PromiseError>,
    ) -> U128 {
        match res {
            Ok(_) => U128(0),
            Err(_) => {
                self.unbook_fee(&token_id, fee.0);
                if let Some(l) = self.launches.get_mut(&token_id) {
                    l.real_near = U128(l.real_near.0.saturating_sub(near_in.0));
                    l.token_reserve = U128(l.token_reserve.0 + tokens_out.0);
                    l.volume = U128(l.volume.0.saturating_sub(amount.0));
                    if is_dev {
                        l.dev_bought = U128(l.dev_bought.0.saturating_sub(tokens_out.0));
                    }
                }
                amount
            }
        }
    }


    /// Execute a sell against the curve. The seller sends launch tokens in; the curve prices the
    /// gross wNEAR out (capped at the real wNEAR on the curve — the virtual reserve is never
    /// withdrawable), the 1% fee is skimmed from that, and the seller is paid the remainder in
    /// wNEAR. `on_sell_payout` returns the seller's tokens and rolls the curve back if the wNEAR
    /// payout fails. A zero quote or a payout below `min_out` refunds all tokens with no state
    /// change.
    fn handle_sell(
        &mut self,
        token_id: TokenId,
        seller: AccountId,
        token_in: U128,
        min_out: u128,
    ) -> PromiseOrValue<U128> {
        let info = self.launches.get(&token_id).unwrap().clone();
        require!(info.phase == Phase::Live, "trading is not live");
        let tokens = token_in.0;
        let current_near = info.virtual_near.0 + info.real_near.0;
        let gross = curve::near_out(current_near, info.token_reserve.0, tokens, info.real_near.0);
        if gross == 0 {
            return PromiseOrValue::Value(token_in); // nothing to pay — refund the tokens
        }
        let fee = gross * FEE_BPS / 10_000;
        let seller_near = gross - fee;
        if seller_near < min_out {
            return PromiseOrValue::Value(token_in); // slippage guard — refund the tokens
        }

        // Optimistic state: gross wNEAR leaves the curve (fee retained, remainder paid out), the
        // sold tokens return to the reserve. `on_sell_payout` reverses this if the payout fails.
        self.book_fee(&token_id, fee);
        let launch = self.launches.get_mut(&token_id).unwrap();
        launch.real_near = U128(launch.real_near.0 - gross);
        launch.token_reserve = U128(launch.token_reserve.0 + tokens);
        launch.volume = U128(launch.volume.0 + gross);
        emit(
            "sell",
            json!({ "token_id": token_id, "seller": seller, "tokens_in": token_in,
                    "near_out": U128(seller_near), "fee": U128(fee),
                    "real_near": launch.real_near, "token_reserve": launch.token_reserve }),
        );

        let pay = Self::ft_transfer_wnear(&seller, seller_near);
        PromiseOrValue::Promise(pay.then(
            Self::ext(env::current_account_id())
                .with_static_gas(GAS_FOR_DELIVER_CB)
                .on_sell_payout(token_id, token_in, U128(gross), U128(fee)),
        ))
    }

    /// Resolve a sell's wNEAR payout. On success the seller is paid, so we keep their tokens
    /// (refund 0). On failure we unbook the fee, restore the curve, and refund all tokens.
    #[private]
    pub fn on_sell_payout(
        &mut self,
        token_id: TokenId,
        token_in: U128,
        gross: U128,
        fee: U128,
        #[callback_result] res: Result<(), PromiseError>,
    ) -> U128 {
        match res {
            Ok(_) => U128(0),
            Err(_) => {
                self.unbook_fee(&token_id, fee.0);
                if let Some(l) = self.launches.get_mut(&token_id) {
                    l.real_near = U128(l.real_near.0 + gross.0);
                    l.token_reserve = U128(l.token_reserve.0.saturating_sub(token_in.0));
                    l.volume = U128(l.volume.0.saturating_sub(gross.0));
                }
                token_in
            }
        }
    }

    /// Reverse one trade's booked fee (protocol cut + the launch's three accrual buckets),
    /// recomputed with the same formulas used at booking so the reversal is exact. Called from
    /// `on_buy_deliver`/`on_sell_payout` when the delivery leg failed. Saturating subtraction is
    /// defensive: within a single transaction nothing can spend the just-booked fee before this runs.
    fn unbook_fee(&mut self, token_id: &TokenId, fee: u128) {
        let protocol_cut = fee * self.protocol_bps as u128 / 10_000;
        let pool_cut = fee - protocol_cut;
        let split = match self.launches.get(token_id) {
            Some(l) => l.split.clone(),
            None => return,
        };
        self.protocol_fees = U128(self.protocol_fees.0.saturating_sub(protocol_cut));
        if let Some(launch) = self.launches.get_mut(token_id) {
            launch.fees_collected = U128(launch.fees_collected.0.saturating_sub(pool_cut));
        }
        let creator_part = pool_cut * split.creator_bps as u128 / 10_000;
        let buyback_part = pool_cut * split.buyback_bps as u128 / 10_000;
        let holder_part = pool_cut - creator_part - buyback_part;
        if let Some(accr) = self.accruals.get_mut(token_id) {
            accr.creator = U128(accr.creator.0.saturating_sub(creator_part));
            accr.buyback = U128(accr.buyback.0.saturating_sub(buyback_part));
            accr.holder = U128(accr.holder.0.saturating_sub(holder_part));
        }
    }

    // ---------- claims (stage 1C) ----------

    /// Pay the creator their accrued cash share (the `creator` bucket) in wNEAR. Only the
    /// launch's creator can call this. The accrual is zeroed optimistically and restored by
    /// the callback if the wNEAR transfer fails, so a failed payout never burns the balance.
    pub fn claim_creator_fees(&mut self, token_id: TokenId) -> Promise {
        let creator = self
            .launches
            .get(&token_id)
            .expect("unknown launch token")
            .creator
            .clone();
        require!(
            env::predecessor_account_id() == creator,
            "only the launch creator can claim"
        );
        let accr = self.accruals.get_mut(&token_id).expect("nothing accrued");
        let amount = accr.creator.0;
        require!(amount > 0, "nothing to claim");
        accr.creator = U128(0);
        emit("claim", json!({ "token_id": token_id, "kind": "creator", "amount": U128(amount) }));

        Self::ft_transfer_wnear(&creator, amount).then(
            Self::ext(env::current_account_id())
                .with_static_gas(GAS_FOR_CLAIM_CB)
                .on_creator_claim(token_id, U128(amount)),
        )
    }

    /// Pay the protocol owner the accrued protocol fees in wNEAR. Owner-only, same
    /// zero-then-restore-on-failure pattern as the creator claim.
    pub fn claim_protocol_fees(&mut self) -> Promise {
        require!(
            env::predecessor_account_id() == self.owner_id,
            "only the owner can claim protocol fees"
        );
        let amount = self.protocol_fees.0;
        require!(amount > 0, "nothing to claim");
        self.protocol_fees = U128(0);
        let owner = self.owner_id.clone();
        emit("claim", json!({ "kind": "protocol", "amount": U128(amount) }));

        Self::ft_transfer_wnear(&owner, amount).then(
            Self::ext(env::current_account_id())
                .with_static_gas(GAS_FOR_CLAIM_CB)
                .on_protocol_claim(U128(amount)),
        )
    }

    #[private]
    pub fn on_creator_claim(
        &mut self,
        token_id: TokenId,
        amount: U128,
        #[callback_result] res: Result<(), PromiseError>,
    ) {
        if res.is_err() {
            if let Some(accr) = self.accruals.get_mut(&token_id) {
                accr.creator = U128(accr.creator.0 + amount.0);
            }
        }
    }

    #[private]
    pub fn on_protocol_claim(
        &mut self,
        amount: U128,
        #[callback_result] res: Result<(), PromiseError>,
    ) {
        if res.is_err() {
            self.protocol_fees = U128(self.protocol_fees.0 + amount.0);
        }
    }

    /// wNEAR ft_transfer payout leg shared by the claim methods. Attaches the required 1
    /// yoctoNEAR; the receiver must already be storage-registered on wrap.testnet.
    fn ft_transfer_wnear(receiver: &AccountId, amount: u128) -> Promise {
        let args = json!({ "receiver_id": receiver, "amount": U128(amount) })
            .to_string()
            .into_bytes();
        Promise::new(WNEAR.parse().unwrap()).function_call(
            "ft_transfer".to_string(),
            args,
            NearToken::from_yoctonear(1),
            GAS_FOR_FT_TRANSFER,
        )
    }

    /// Deliver launch tokens from the router's own held supply to a buyer/seller. Attaches the
    /// required 1 yoctoNEAR; the receiver must be storage-registered on the token.
    fn ft_transfer_token(token_id: &TokenId, receiver: &AccountId, amount: u128) -> Promise {
        let args = json!({ "receiver_id": receiver, "amount": U128(amount) })
            .to_string()
            .into_bytes();
        Promise::new(token_id.clone()).function_call(
            "ft_transfer".to_string(),
            args,
            NearToken::from_yoctonear(1),
            GAS_FOR_FT_TRANSFER,
        )
    }

    // ---------- views ----------

    /// Preview a buy: tokens the curve would deliver for `near_in` wNEAR *after* the 1% fee is
    /// skimmed (pass the gross wNEAR the buyer would send). Read-only; ignores phase + cap.
    pub fn quote_buy(&self, token_id: TokenId, amount: U128) -> U128 {
        let info = match self.launches.get(&token_id) {
            Some(i) => i,
            None => return U128(0),
        };
        let near_in = amount.0 - amount.0 * FEE_BPS / 10_000;
        let current_near = info.virtual_near.0 + info.real_near.0;
        U128(curve::tokens_out(info.token_reserve.0, current_near, near_in))
    }

    /// Preview a sell: net wNEAR the seller would receive for `token_in` tokens, after the 1% fee
    /// and the real-wNEAR cap. Read-only.
    pub fn quote_sell(&self, token_id: TokenId, token_in: U128) -> U128 {
        let info = match self.launches.get(&token_id) {
            Some(i) => i,
            None => return U128(0),
        };
        let current_near = info.virtual_near.0 + info.real_near.0;
        let gross =
            curve::near_out(current_near, info.token_reserve.0, token_in.0, info.real_near.0);
        U128(gross - gross * FEE_BPS / 10_000)
    }



    /// Booked-but-unspent fee buckets for a launch (creator claimable, buyback pending,
    /// holder pending). `None` until the launch has taken its first routed buy.
    pub fn get_accrual(&self, token_id: TokenId) -> Option<Accrual> {
        self.accruals.get(&token_id).cloned()
    }

    pub fn get_launch(&self, token_id: TokenId) -> Option<LaunchInfo> {
        self.launches.get(&token_id).cloned()
    }

    pub fn get_launches(&self, from_index: Option<u32>, limit: Option<u32>) -> Vec<LaunchInfo> {
        let from = from_index.unwrap_or(0) as usize;
        let limit = limit.unwrap_or(50) as usize;
        self.launches.values().skip(from).take(limit).cloned().collect()
    }

    pub fn get_num_launches(&self) -> u32 {
        self.launches.len()
    }

    pub fn get_owner(&self) -> AccountId {
        self.owner_id.clone()
    }

    pub fn get_protocol_bps(&self) -> u16 {
        self.protocol_bps
    }

    pub fn get_protocol_fees(&self) -> U128 {
        self.protocol_fees
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use near_sdk::test_utils::VMContextBuilder;
    use near_sdk::testing_env;

    fn acct(s: &str) -> AccountId {
        s.parse().unwrap()
    }

    /// Set the mocked VM predecessor for the next contract call.
    fn set_predecessor(who: &str) {
        let ctx = VMContextBuilder::new()
            .predecessor_account_id(acct(who))
            .build();
        testing_env!(ctx);
    }

    /// Enter the context of a `#[private]` self-callback (predecessor == current account).
    fn set_self_callback() {
        let ctx = VMContextBuilder::new()
            .current_account_id(acct("router.testnet"))
            .predecessor_account_id(acct("router.testnet"))
            .build();
        testing_env!(ctx);
    }

    fn new_contract(owner: &str) -> Contract {
        set_predecessor(owner);
        Contract::new(acct(owner))
    }

    /// Register a 70/20/10 Economy launch: virtual reserve 1e6, on-curve supply 1e6, graduation
    /// threshold 500_000 real wNEAR (small round numbers so both the fee split and the curve output
    /// are exactly predictable, and one 1e6 buy — real_near 990_000 — crosses the threshold).
    fn with_launch(owner: &str, tok: &str, creator: &str) -> Contract {
        let mut c = new_contract(owner);
        set_predecessor(owner);
        c.register_launch(
            acct(tok),
            acct(creator),
            "Test".into(),
            "TST".into(),
            Tier::Economy,
            U128(1_000_000),
            U128(1_000_000),
            U128(500_000),
            7000,
            2000,
            1000,
            None,
        );
        c
    }

    /// Deposit the supply (msg "seed") so `token_reserve` == on-curve supply. Still Seeding.
    fn seed(c: &mut Contract, tok: &str, who: &str) {
        set_predecessor(tok); // the launch token contract calls ft_on_transfer
        let _ = c.ft_on_transfer(acct(who), U128(1_000_000), r#"{"action":"seed","min_out":"0"}"#.into());
    }

    /// A seeded + live launch ready for public buys/sells.
    fn live_launch(owner: &str, tok: &str, creator: &str) -> Contract {
        let mut c = with_launch(owner, tok, creator);
        seed(&mut c, tok, creator);
        set_predecessor(owner);
        c.go_live(acct(tok));
        c
    }

    fn buy_msg(tok: &str, min_out: u128, dev: bool) -> String {
        json!({ "token_id": tok, "min_out": U128(min_out), "dev_buy": dev }).to_string()
    }

    fn sell_msg(min_out: u128) -> String {
        json!({ "action": "sell", "min_out": U128(min_out) }).to_string()
    }

    /// Run a public buy of `amount` wNEAR; assert it filled (returned a delivery promise, not a
    /// refund) and return the contract.
    fn assert_filled(res: PromiseOrValue<U128>) {
        match res {
            PromiseOrValue::Promise(_) => {}
            PromiseOrValue::Value(v) => panic!("expected a fill, got refund of {}", v.0),
        }
    }

    /// Assert the buy/sell was rejected with a full refund of `expected`.
    fn assert_refunded(res: PromiseOrValue<U128>, expected: u128) {
        match res {
            PromiseOrValue::Value(v) => assert_eq!(v.0, expected),
            PromiseOrValue::Promise(_) => panic!("expected a refund, got a fill"),
        }
    }



    #[test]
    fn new_sets_owner_and_default_protocol_bps() {
        let c = new_contract("owner.testnet");
        assert_eq!(c.get_owner(), acct("owner.testnet"));
        assert_eq!(c.get_protocol_bps(), 1000); // 10%
        assert_eq!(c.get_protocol_fees(), U128(0));
        assert_eq!(c.get_num_launches(), 0);
    }

    #[test]
    fn register_launch_stores_immutable_params() {
        let c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        assert_eq!(c.get_num_launches(), 1);
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.creator, acct("creator.testnet"));
        assert_eq!(info.tier, Tier::Economy);
        assert_eq!(info.phase, Phase::Seeding);
        assert_eq!(info.virtual_near, U128(1_000_000));
        assert_eq!(info.on_curve_supply, U128(1_000_000));
        assert_eq!(info.graduation_near, U128(500_000));
        assert_eq!(info.token_reserve, U128(0)); // not seeded yet
        assert_eq!(info.real_near, U128(0));
        assert_eq!(info.split.creator_bps, 7000);
        assert_eq!(info.split.buyback_bps, 2000);
        assert_eq!(info.split.holder_bps, 1000);
        assert_eq!(info.fees_collected, U128(0));
        assert_eq!(info.volume, U128(0));
        // no accrual until the first buy
        assert!(c.get_accrual(acct("tok.testnet")).is_none());
    }

    #[test]
    #[should_panic(expected = "launch already registered")]
    fn register_launch_rejects_duplicate() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("owner.testnet");
        c.register_launch(
            acct("tok.testnet"),
            acct("creator.testnet"),
            "Test".into(),
            "TST".into(),
            Tier::Economy,
            U128(1_000_000),
            U128(1_000_000),
            U128(500_000),
            10000,
            0,
            0,
            None,
        );
    }

    #[test]
    #[should_panic(expected = "fee split must total 100%")]
    fn register_launch_rejects_bad_split() {
        let mut c = new_contract("owner.testnet");
        c.register_launch(
            acct("tok.testnet"),
            acct("creator.testnet"),
            "Test".into(),
            "TST".into(),
            Tier::Economy,
            U128(1_000_000),
            U128(1_000_000),
            U128(500_000),
            7000,
            2000,
            500, // sums to 9500, not 10000
            None,
        );
    }

    #[test]
    #[should_panic(expected = "only the owner can register launches")]
    fn register_launch_rejects_non_owner() {
        let mut c = new_contract("owner.testnet");
        set_predecessor("attacker.testnet"); // squatter trying to claim a token_id
        c.register_launch(
            acct("tok.testnet"),
            acct("attacker.testnet"),
            "Test".into(),
            "TST".into(),
            Tier::Express,
            U128(1_000_000),
            U128(1_000_000),
            U128(500_000),
            10000,
            0,
            0,
            None,
        );
    }

    // ---------- seeding + go-live ----------

    #[test]
    fn seed_sets_the_token_reserve() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.token_reserve, U128(1_000_000));
        assert_eq!(info.phase, Phase::Seeding); // still seeding until go_live
    }

    #[test]
    #[should_panic(expected = "seed must equal the on-curve supply")]
    fn seed_rejects_wrong_amount() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("tok.testnet");
        let _ = c.ft_on_transfer(acct("creator.testnet"), U128(999), sell_msg(0).replace("sell", "seed"));
    }

    #[test]
    #[should_panic(expected = "only creator or owner can seed")]
    fn seed_rejects_stranger() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("tok.testnet");
        let _ = c.ft_on_transfer(acct("stranger.testnet"), U128(1_000_000), r#"{"action":"seed","min_out":"0"}"#.into());
    }

    #[test]
    #[should_panic(expected = "curve already seeded")]
    fn seed_rejects_double_seed() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
    }

    #[test]
    #[should_panic(expected = "seed the on-curve supply first")]
    fn go_live_rejects_unseeded() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("owner.testnet");
        c.go_live(acct("tok.testnet"));
    }

    #[test]
    fn go_live_opens_trading() {
        let c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().phase, Phase::Live);
    }

    // ---------- buys ----------

    #[test]
    fn buy_books_fee_and_advances_the_curve() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            buy_msg("tok.testnet", 0, false),
        ));
        // fee = 1% of 1_000_000 = 10_000; protocol 10% = 1_000; pool 90% = 9_000 (70/20/10 split)
        assert_eq!(c.get_protocol_fees(), U128(1_000));
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(6_300));
        assert_eq!(a.buyback, U128(1_800));
        assert_eq!(a.holder, U128(900));
        // curve: near_in = 990_000, tokens_out = 990_000*1_000_000/1_990_000 = 497_487
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.fees_collected, U128(9_000));
        assert_eq!(info.real_near, U128(990_000));
        assert_eq!(info.token_reserve, U128(1_000_000 - 497_487));
        assert_eq!(info.volume, U128(1_000_000)); // real wNEAR traded
    }

    #[test]
    #[should_panic(expected = "trading is not live")]
    fn buy_rejected_before_go_live() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet"); // seeded but not live
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, false));
    }

    #[test]
    fn buy_below_min_out_refunds_in_full() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        // demand more tokens than the curve can deliver → full refund, no state change
        assert_refunded(
            c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 999_999_999, false)),
            1_000_000,
        );
        assert_eq!(c.get_protocol_fees(), U128(0));
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().real_near, U128(0));
    }

    #[test]
    fn buy_delivery_failure_rolls_back_and_refunds() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, false)));
        // the token delivery leg fails → callback unwinds everything and refunds the wNEAR
        set_self_callback();
        let refund = c.on_buy_deliver(
            acct("tok.testnet"),
            U128(1_000_000),
            U128(990_000),
            U128(497_487),
            U128(10_000),
            false,
            Err(PromiseError::Failed),
        );
        assert_eq!(refund, U128(1_000_000));
        assert_eq!(c.get_protocol_fees(), U128(0));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.real_near, U128(0));
        assert_eq!(info.token_reserve, U128(1_000_000)); // reserve restored
        assert_eq!(info.volume, U128(0));
    }

    #[test]
    fn buy_delivery_success_keeps_the_wnear() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, false)));
        set_self_callback();
        let refund = c.on_buy_deliver(
            acct("tok.testnet"),
            U128(1_000_000),
            U128(990_000),
            U128(497_487),
            U128(10_000),
            false,
            Ok(()),
        );
        assert_eq!(refund, U128(0)); // delivered — no wNEAR refunded
        assert_eq!(c.get_protocol_fees(), U128(1_000)); // fee kept
    }

    // ---------- dev buy (anti-rug 4% cap) ----------

    #[test]
    fn dev_buy_within_cap_succeeds() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet"); // dev buy happens pre-launch (Seeding)
        set_predecessor(WNEAR);
        // amount 10_000 → near_in 9_900 → out = 1e6*9_900/1_009_900 = 9_802 (< 40_000 cap)
        assert_filled(c.ft_on_transfer(acct("creator.testnet"), U128(10_000), buy_msg("tok.testnet", 0, true)));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.dev_bought, U128(9_802));
    }

    #[test]
    fn dev_buy_over_4pct_cap_is_refunded() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        // a 1_000_000 buy would yield 497_487 tokens ≫ 40_000 (4% of 1e6) → refused
        assert_refunded(
            c.ft_on_transfer(acct("creator.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, true)),
            1_000_000,
        );
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().dev_bought, U128(0));
    }

    #[test]
    #[should_panic(expected = "only the creator can dev buy")]
    fn dev_buy_rejects_non_creator() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(acct("someone.testnet"), U128(10_000), buy_msg("tok.testnet", 0, true));
    }

    #[test]
    #[should_panic(expected = "dev buy is only allowed before launch")]
    fn dev_buy_rejected_after_go_live() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(acct("creator.testnet"), U128(10_000), buy_msg("tok.testnet", 0, true));
    }

    // ---------- sells ----------

    #[test]
    fn sell_pays_wnear_and_reverses_the_curve() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, false)));
        // now real_near=990_000, reserve=502_513; sell the 497_487 tokens back
        set_predecessor("tok.testnet");
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(497_487), sell_msg(0)));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        // gross out = 1_990_000*497_487/1_000_000 = 989_999 (< real_near cap); real_near left = 1
        assert_eq!(info.real_near, U128(1));
        assert_eq!(info.token_reserve, U128(1_000_000)); // tokens returned to the curve
        assert!(info.volume.0 > 1_000_000); // buy + sell gross both counted
    }

    #[test]
    fn sell_can_never_drain_more_than_real_wnear() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, false)));
        // dump a huge amount of tokens — payout is capped at the 990_000 real wNEAR on the curve
        set_predecessor("tok.testnet");
        assert_filled(c.ft_on_transfer(acct("whale.testnet"), U128(10_000_000), sell_msg(0)));
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().real_near, U128(0));
    }

    #[test]
    fn sell_payout_failure_returns_tokens_and_restores_curve() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("tok.testnet", 0, false)));
        set_predecessor("tok.testnet");
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(497_487), sell_msg(0)));
        let before = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(before.token_reserve, U128(1_000_000));
        // the wNEAR payout leg fails → seller's tokens are returned, curve rolled back
        set_self_callback();
        let refund = c.on_sell_payout(
            acct("tok.testnet"),
            U128(497_487),
            U128(989_999),
            U128(9_899),
            Err(PromiseError::Failed),
        );
        assert_eq!(refund, U128(497_487)); // all tokens returned to the seller
        let after = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(after.real_near, U128(990_000)); // restored
        assert_eq!(after.token_reserve, U128(502_513)); // restored
    }

    #[test]
    #[should_panic(expected = "trading is not live")]
    fn sell_rejected_before_go_live() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        set_predecessor("tok.testnet");
        let _ = c.ft_on_transfer(acct("seller.testnet"), U128(1_000), sell_msg(0));
    }

    // ---------- graduation ----------

    /// Drive real_near over the 500_000 threshold with one 1_000_000 buy (real_near → 990_000).
    fn ready_to_graduate() -> Contract {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            buy_msg("tok.testnet", 0, false),
        ));
        c
    }

    #[test]
    fn graduate_closes_the_curve_once_threshold_is_met() {
        let mut c = ready_to_graduate();
        set_predecessor("anyone.testnet"); // permissionless once the threshold is reached
        let info = c.graduate(acct("tok.testnet"));
        assert_eq!(info.phase, Phase::Graduated);
        // leftover tokens + real wNEAR stay held by the router as the earmarked pool seed
        assert_eq!(info.real_near, U128(990_000));
        assert_eq!(info.token_reserve, U128(502_513));
    }

    #[test]
    #[should_panic(expected = "graduation threshold not reached")]
    fn graduate_rejected_below_threshold() {
        // small buy: real_near = 100_000*0.99 = 99_000 < 500_000 threshold
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(100_000), buy_msg("tok.testnet", 0, false)));
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct("tok.testnet"));
    }

    #[test]
    #[should_panic(expected = "launch is not live")]
    fn graduate_rejected_before_go_live() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct("tok.testnet")); // still Seeding
    }

    #[test]
    #[should_panic(expected = "launch is not live")]
    fn graduate_is_not_repeatable() {
        let mut c = ready_to_graduate();
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct("tok.testnet"));
        let _ = c.graduate(acct("tok.testnet")); // already Graduated -> rejected
    }

    #[test]
    #[should_panic(expected = "trading is not live")]
    fn buy_rejected_after_graduation() {
        let mut c = ready_to_graduate();
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct("tok.testnet"));
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(acct("buyer.testnet"), U128(1_000), buy_msg("tok.testnet", 0, false));
    }

    #[test]
    #[should_panic(expected = "trading is not live")]
    fn sell_rejected_after_graduation() {
        let mut c = ready_to_graduate();
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct("tok.testnet"));
        set_predecessor("tok.testnet");
        let _ = c.ft_on_transfer(acct("buyer.testnet"), U128(1_000), sell_msg(0));
    }

    // ---------- pool seeding (DCL migration) ----------

    /// A graduated launch (curve closed): leftover token_reserve 502_513, real_near 990_000.
    fn graduated() -> Contract {
        let mut c = ready_to_graduate();
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct("tok.testnet"));
        c
    }

    /// Owner context with ample balance so the promise batch's attached deposits are covered.
    fn set_owner_with_balance() {
        let ctx = VMContextBuilder::new()
            .current_account_id(acct("router.testnet"))
            .predecessor_account_id(acct("owner.testnet"))
            .account_balance(NearToken::from_near(10))
            .build();
        testing_env!(ctx);
    }

    #[test]
    fn seed_pool_moves_graduated_launch_into_pooling() {
        let mut c = graduated();
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80); // aligned to point_delta 40
        // in-flight lock: phase is Pooling until on_pool_seeded resolves
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().phase, Phase::Pooling);
    }

    #[test]
    #[should_panic(expected = "only the owner can seed the pool")]
    fn seed_pool_rejects_non_owner() {
        let mut c = graduated();
        set_predecessor("attacker.testnet");
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80);
    }

    #[test]
    #[should_panic(expected = "launch has not graduated")]
    fn seed_pool_rejects_before_graduation() {
        let mut c = ready_to_graduate(); // Live, not graduated
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80);
    }

    #[test]
    #[should_panic(expected = "points must align to point_delta")]
    fn seed_pool_rejects_misaligned_points() {
        let mut c = graduated();
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 0, 41, 80); // 41 not a multiple of 40
    }

    #[test]
    #[should_panic(expected = "init_point <= left_point < right_point")]
    fn seed_pool_rejects_bad_point_order() {
        let mut c = graduated();
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 80, 40, 0); // range not strictly above init
    }

    #[test]
    #[should_panic(expected = "launch has not graduated (or is already pooling/pooled)")]
    fn seed_pool_is_not_repeatable_while_pooling() {
        let mut c = graduated();
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80); // → Pooling
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80); // re-fire blocked
    }

    #[test]
    fn on_pool_seeded_success_marks_pooled_and_clears_reserve() {
        let mut c = graduated();
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80);
        set_self_callback();
        let ok = c.on_pool_seeded(
            acct("tok.testnet"),
            U128(502_513), // the migrated token_reserve
            Ok(json!("tok.testnet|wrap.testnet|2000#0")), // lpt id from add_liquidity
        );
        assert!(ok);
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.phase, Phase::Pooled);
        assert_eq!(info.token_reserve, U128(0)); // tokens now in the locked DCL position
        assert_eq!(info.real_near, U128(990_000)); // real wNEAR stays with the router
    }

    #[test]
    fn on_pool_seeded_failure_reverts_to_graduated_for_retry() {
        let mut c = graduated();
        set_owner_with_balance();
        let _ = c.seed_pool(acct("tok.testnet"), 0, 40, 80);
        set_self_callback();
        let ok = c.on_pool_seeded(acct("tok.testnet"), U128(502_513), Err(PromiseError::Failed));
        assert!(!ok);
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.phase, Phase::Graduated); // reverted — retryable
        assert_eq!(info.token_reserve, U128(502_513)); // untouched on failure
    }

    /// Graduate an arbitrary token id (so we can exercise the token_y ordering branch).
    fn graduated_token(tok: &str) -> Contract {
        let mut c = live_launch("owner.testnet", tok, "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg(tok, 0, false)));
        set_predecessor("anyone.testnet");
        let _ = c.graduate(acct(tok));
        c
    }

    #[test]
    fn seed_pool_token_y_accepts_below_spot_range() {
        // "zap.testnet" > "wrap.testnet" -> launch is token_y -> range must be strictly BELOW spot.
        let mut c = graduated_token("zap.testnet");
        set_owner_with_balance();
        let _ = c.seed_pool(acct("zap.testnet"), 80, 0, 40); // left < right <= init
        assert_eq!(c.get_launch(acct("zap.testnet")).unwrap().phase, Phase::Pooling);
    }

    #[test]
    #[should_panic(expected = "left_point < right_point <= init_point")]
    fn seed_pool_token_y_rejects_above_spot_order() {
        let mut c = graduated_token("zap.testnet");
        set_owner_with_balance();
        let _ = c.seed_pool(acct("zap.testnet"), 0, 40, 80); // token_x-style order is wrong for token_y
    }

    // ---------- dispatch guards ----------

    #[test]
    #[should_panic(expected = "unknown launch token")]
    fn buy_rejects_unknown_token() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(acct("buyer.testnet"), U128(1_000_000), buy_msg("ghost.testnet", 0, false));
    }

    #[test]
    #[should_panic(expected = "unknown launch token")]
    fn token_hook_rejects_unregistered_token() {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("random-token.testnet"); // not a registered launch
        let _ = c.ft_on_transfer(acct("seller.testnet"), U128(1_000), sell_msg(0));
    }

    #[test]
    fn quotes_match_the_curve() {
        let c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        // buy quote: near_in 990_000 → 497_487 tokens
        assert_eq!(c.quote_buy(acct("tok.testnet"), U128(1_000_000)), U128(497_487));
        // sell quote on an empty real reserve is 0 (nothing real to pay out)
        assert_eq!(c.quote_sell(acct("tok.testnet"), U128(100_000)), U128(0));
    }

    // ---------- claims ----------

    /// register + seed + go-live + one 1_000_000 buy, leaving creator=6_300, protocol=1_000.
    fn funded() -> Contract {
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            buy_msg("tok.testnet", 0, false),
        ));
        c
    }

    #[test]
    fn claim_creator_fees_zeroes_the_creator_bucket() {
        let mut c = funded();
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet"));
        // optimistically zeroed; buyback/holder untouched
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(0));
        assert_eq!(a.buyback, U128(1_800));
        assert_eq!(a.holder, U128(900));
    }

    #[test]
    #[should_panic(expected = "only the launch creator can claim")]
    fn claim_creator_fees_rejects_non_creator() {
        let mut c = funded();
        set_predecessor("someone.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet"));
    }

    #[test]
    #[should_panic(expected = "nothing to claim")]
    fn claim_creator_fees_rejects_empty() {
        let mut c = funded();
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // drains creator bucket
        let _ = c.claim_creator_fees(acct("tok.testnet")); // now empty -> panics
    }

    #[test]
    fn failed_creator_payout_restores_accrual() {
        let mut c = funded();
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // zeroes to 0
        set_self_callback();
        c.on_creator_claim(acct("tok.testnet"), U128(6_300), Err(PromiseError::Failed));
        assert_eq!(c.get_accrual(acct("tok.testnet")).unwrap().creator, U128(6_300));
    }

    #[test]
    fn claim_protocol_fees_owner_only_and_zeroes() {
        let mut c = funded();
        set_predecessor("creator.testnet");
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            c.claim_protocol_fees()
        }));
        assert!(caught.is_err(), "non-owner must not claim protocol fees");
        set_predecessor("owner.testnet");
        let _ = c.claim_protocol_fees();
        assert_eq!(c.get_protocol_fees(), U128(0));
    }

    // ==================== STRESS TESTS (user-safety hardening) ====================
    // Three risk classes, hardened one by one:
    //   1) arithmetic / overflow / rounding   2) access control   3) reentrancy / rollback

    /// 1 token/wNEAR with 24 decimals — launchpad-scale magnitudes.
    const E24: u128 = 1_000_000_000_000_000_000_000_000;

    /// Register a launch with fully custom magnitudes + split (no hardcoded 1e6 like `with_launch`).
    fn reg_custom(
        c: &mut Contract, owner: &str, tok: &str, creator: &str,
        vnear: u128, supply: u128, grad: u128, cr: u16, bb: u16, hd: u16,
    ) {
        set_predecessor(owner);
        c.register_launch(
            acct(tok), acct(creator), "S".into(), "S".into(), Tier::Economy,
            U128(vnear), U128(supply), U128(grad), cr, bb, hd, None,
        );
    }

    /// A seeded + live launch at custom magnitudes, ready for public buys/sells.
    fn live_custom(
        owner: &str, tok: &str, creator: &str,
        vnear: u128, supply: u128, grad: u128, cr: u16, bb: u16, hd: u16,
    ) -> Contract {
        let mut c = new_contract(owner);
        reg_custom(&mut c, owner, tok, creator, vnear, supply, grad, cr, bb, hd);
        set_predecessor(tok);
        let _ = c.ft_on_transfer(
            acct(creator), U128(supply), r#"{"action":"seed","min_out":"0"}"#.into(),
        );
        set_predecessor(owner);
        c.go_live(acct(tok));
        c
    }

    // ---------- POINT 1: arithmetic / overflow / rounding ----------

    #[test]
    fn stress_buy_at_launchpad_magnitude_no_overflow() {
        // 1B tokens (24 dec) = 1e33 on-curve, 5000 wNEAR virtual = 5e27, buy 1000 wNEAR gross.
        // The u128 product token_reserve * near_in is ~1e60 — this only survives via U256 mul_div.
        let supply = 1_000_000_000u128 * E24;
        let mut c = live_custom(
            "owner.testnet", "tok.testnet", "creator.testnet",
            5_000 * E24, supply, 3_000 * E24, 7000, 2000, 1000,
        );
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(
            acct("buyer.testnet"), U128(1_000 * E24), buy_msg("tok.testnet", 0, false),
        ));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        let fee = 1_000 * E24 / 100; // FEE_BPS = 100 => exactly 1%
        // real_near is the 99% that stays on the curve; tokens delivered but never the whole reserve.
        assert_eq!(info.real_near, U128(1_000 * E24 - fee));
        assert!(info.token_reserve.0 > 0 && info.token_reserve.0 < supply);
        // Value conservation: protocol + pool == fee, and the three buckets == pool (no leak/mint).
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(
            c.get_protocol_fees().0 + info.fees_collected.0, fee,
            "protocol cut + pool cut must equal the total fee",
        );
        assert_eq!(
            a.creator.0 + a.buyback.0 + a.holder.0, info.fees_collected.0,
            "creator+buyback+holder must equal the pool cut exactly",
        );
    }

    #[test]
    fn stress_fee_split_never_creates_or_destroys_value() {
        // Awkward splits + awkward amounts: buckets + protocol must always re-sum to the exact fee,
        // protocol always takes floor(fee/10), and the holder bucket absorbs every rounding remainder.
        // (Unique token id per case: the mocked VM storage persists across contracts in one test.)
        let mut n = 0u32;
        for (cr, bb, hd) in [(3333u16, 3333, 3334), (1, 1, 9998), (10000, 0, 0), (0, 0, 10000)] {
            for gross in [100u128, 101, 199, 999_999, 123_456_789, 1_000 * E24 + 7] {
                n += 1;
                let tok = format!("r{}.testnet", n);
                let mut c = live_custom(
                    "owner.testnet", &tok, "creator.testnet",
                    5_000 * E24, 1_000_000_000u128 * E24, 3_000 * E24, cr, bb, hd,
                );
                set_predecessor(WNEAR);
                let _ = c.ft_on_transfer(acct("b.testnet"), U128(gross), buy_msg(&tok, 0, false));
                let info = c.get_launch(acct(&tok)).unwrap();
                let (bc, bbk, bh) = c
                    .get_accrual(acct(&tok))
                    .map(|a| (a.creator.0, a.buyback.0, a.holder.0))
                    .unwrap_or((0, 0, 0));
                let fee = gross / 100;
                let protocol = c.get_protocol_fees().0;
                assert_eq!(protocol, fee / 10, "protocol takes floor(fee/10), rounding favors pool");
                assert_eq!(protocol + info.fees_collected.0, fee, "protocol + pool == fee");
                assert_eq!(bc + bbk + bh, info.fees_collected.0, "buckets == pool (no value leak)");
            }
        }
    }

    // ---------- POINT 2: access control ----------
    // The 5 `#[private]` callbacks (on_pool_seeded/on_buy_deliver/on_sell_payout/on_creator_claim/
    // on_protocol_claim) are guarded by near-sdk's caller check, which the macro emits ONLY into the
    // wasm extern wrapper — so it is verified statically (grep confirms all 5 carry #[private]),
    // not here (a unit test calls the inner fn directly and would bypass the wasm-only guard).
    // The privileged entrypoints below use explicit runtime require!()s, so they ARE tested here.

    #[test]
    #[should_panic(expected = "only owner or creator can open trading")]
    fn stress_go_live_rejects_stranger() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        seed(&mut c, "tok.testnet", "creator.testnet");
        set_predecessor("attacker.testnet");
        c.go_live(acct("tok.testnet"));
    }

    // ---------- POINT 3: reentrancy / async rollback ----------

    #[test]
    fn stress_interleaved_buy_rollback_removes_only_its_own_footprint() {
        // Two buys advance the curve; then buy #1's delivery fails. The optimistic-state unwind is
        // additive (unbook_fee + saturating restore), so it must strip EXACTLY buy #1's footprint
        // and leave buy #2 fully intact — even though buy #2 was priced against buy #1's state.
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("b1.testnet"), U128(200_000), buy_msg("tok.testnet", 0, false)));
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("b2.testnet"), U128(300_000), buy_msg("tok.testnet", 0, false)));
        // Fail buy #1's callback (gross 200_000 -> fee 2_000, near_in 198_000, out 165_275).
        set_self_callback();
        let refund = c.on_buy_deliver(
            acct("tok.testnet"), U128(200_000), U128(198_000), U128(165_275), U128(2_000),
            false, Err(PromiseError::Failed),
        );
        assert_eq!(refund, U128(200_000), "failed buy refunds the full wNEAR sent");
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        // Only buy #2 (gross 300_000 -> fee 3_000, near_in 297_000, out 165_828) survives.
        assert_eq!(info.real_near, U128(297_000));
        assert_eq!(info.token_reserve, U128(1_000_000 - 165_828));
        assert_eq!(info.fees_collected, U128(2_700));
        assert_eq!(info.volume, U128(300_000));
        assert_eq!(c.get_protocol_fees(), U128(300));
        assert_eq!((a.creator.0, a.buyback.0, a.holder.0), (1_890, 540, 270));
    }

    #[test]
    #[should_panic(expected = "nothing to claim")]
    fn stress_no_double_claim_after_successful_payout() {
        // Claim zeroes the bucket optimistically; a SUCCESSFUL callback keeps it zeroed. A second
        // claim must then find nothing — the success path leaves no window to double-spend fees.
        let mut c = funded();
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet"));
        set_self_callback();
        c.on_creator_claim(acct("tok.testnet"), U128(6_300), Ok(())); // success: no restore
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // empty -> panics
    }

    #[test]
    fn stress_failed_buy_fully_unwinds_at_magnitude() {
        // A big buy with an awkward 3333/3333/3334 split, then a failed delivery. Every bucket must
        // return to exactly zero — no dust survives the unbook at launchpad magnitude.
        let supply = 1_000_000_000u128 * E24;
        let mut c = live_custom(
            "owner.testnet", "tok.testnet", "creator.testnet",
            5_000 * E24, supply, 3_000 * E24, 3333, 3333, 3334,
        );
        set_predecessor(WNEAR);
        let gross = 777 * E24 + 7;
        assert_filled(c.ft_on_transfer(acct("b.testnet"), U128(gross), buy_msg("tok.testnet", 0, false)));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        let near_in = gross - gross / 100;
        let out = supply - info.token_reserve.0;
        set_self_callback();
        let refund = c.on_buy_deliver(
            acct("tok.testnet"), U128(gross), U128(near_in), U128(out), U128(gross / 100),
            false, Err(PromiseError::Failed),
        );
        assert_eq!(refund, U128(gross));
        let after = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(after.real_near, U128(0));
        assert_eq!(after.token_reserve.0, supply);
        assert_eq!(after.fees_collected, U128(0));
        assert_eq!(after.volume, U128(0));
        assert_eq!(c.get_protocol_fees(), U128(0));
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator.0 + a.buyback.0 + a.holder.0, 0);
    }

    #[test]
    fn stress_mass_dump_zeroes_real_near_without_underflow() {
        // Sellers can never extract more wNEAR than the curve holds: near_out caps payout at
        // real_near, so dumping 10x the circulating supply floors real_near at 0 — never underflows.
        let supply = 1_000_000_000u128 * E24;
        let mut c = live_custom(
            "owner.testnet", "tok.testnet", "creator.testnet",
            5_000 * E24, supply, 3_000 * E24, 7000, 2000, 1000,
        );
        set_predecessor(WNEAR);
        assert_filled(c.ft_on_transfer(acct("whale.testnet"), U128(2_000 * E24), buy_msg("tok.testnet", 0, false)));
        let bought = supply - c.get_launch(acct("tok.testnet")).unwrap().token_reserve.0;
        set_predecessor("tok.testnet");
        assert_filled(c.ft_on_transfer(acct("whale.testnet"), U128(bought.saturating_mul(10)), sell_msg(0)));
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().real_near, U128(0));
    }

    // ---------- ATTACKER PLAYBOOK: concrete exploits that MUST fail ----------

    #[test]
    fn hack_round_trip_cannot_extract_profit() {
        // Attacker buys then instantly sells everything back. After 1% each way + the real-wNEAR
        // cap, the realizable payout is strictly LESS than what they put in — no free money.
        let mut n = 0u32;
        for spend in [10_000u128, 100_000, 250_000, 400_000] {
            n += 1;
            let tok = format!("h{}.testnet", n);
            let mut c = live_custom(
                "owner.testnet", &tok, "attacker.testnet",
                1_000_000, 1_000_000, 500_000, 7000, 2000, 1000,
            );
            set_predecessor(WNEAR);
            assert_filled(c.ft_on_transfer(acct("attacker.testnet"), U128(spend), buy_msg(&tok, 0, false)));
            let got = 1_000_000 - c.get_launch(acct(&tok)).unwrap().token_reserve.0;
            let realizable = c.quote_sell(acct(&tok), U128(got)).0;
            assert!(realizable < spend, "round-trip must lose to fees+cap: got {} back for {}", realizable, spend);
        }
    }

    #[test]
    fn hack_sell_into_empty_curve_pays_zero() {
        // real_near = 0 (nobody ever bought). An attacker dumping tokens must get the tokens back
        // and ZERO wNEAR — the virtual/shadow reserve is never a withdrawable pot.
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("tok.testnet");
        assert_refunded(
            c.ft_on_transfer(acct("attacker.testnet"), U128(500_000), sell_msg(0)),
            500_000,
        );
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().real_near, U128(0));
    }

    #[test]
    #[should_panic(expected = "only the launch creator can claim")]
    fn hack_creator_cannot_claim_another_launchs_fees() {
        // Mallory legitimately owns launch tok2, then tries to drain the DIFFERENT launch tok's fees.
        let mut c = funded(); // tok.testnet has accrued creator fees, creator = creator.testnet
        set_predecessor("owner.testnet");
        c.register_launch(
            acct("tok2.testnet"), acct("mallory.testnet"), "M".into(), "M".into(),
            Tier::Economy, U128(1_000_000), U128(1_000_000), U128(500_000), 7000, 2000, 1000, None,
        );
        set_predecessor("mallory.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // not her launch -> panic
    }

    #[test]
    #[should_panic(expected = "nothing to claim")]
    fn hack_reentrant_double_claim_before_callback() {
        // Simulate a reentrancy window: claim zeroes the bucket optimistically, then the attacker
        // "re-enters" and claims AGAIN before the payout callback resolves. Bucket is already 0 -> no
        // second payout is ever booked.
        let mut c = funded();
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // optimistic zero
        let _ = c.claim_creator_fees(acct("tok.testnet")); // re-entry -> nothing to claim
    }

    #[test]
    fn hack_adversarial_sequence_never_pays_out_more_than_paid_in() {
        // The global safety invariant: across an arbitrary attacker-driven mix of buys and sells,
        // real_near (the only pot sells draw from) NEVER exceeds the cumulative gross wNEAR paid in,
        // and never underflows (an underflow would panic and fail the test).
        let mut c = live_launch("owner.testnet", "tok.testnet", "creator.testnet");
        let mut deposited = 0u128;
        for (who, amt) in [("a", 50_000u128), ("b", 120_000), ("c", 30_000), ("d", 200_000)] {
            set_predecessor(WNEAR);
            assert_filled(c.ft_on_transfer(acct(&format!("{}.testnet", who)), U128(amt), buy_msg("tok.testnet", 0, false)));
            deposited += amt;
            assert!(c.get_launch(acct("tok.testnet")).unwrap().real_near.0 <= deposited, "real_near must never exceed wNEAR paid in");
        }
        // Sells (last one absurdly large) can only ever drain down to 0 — never past it.
        for amt in [40_000u128, 15_000, 10_000_000_000] {
            set_predecessor("tok.testnet");
            let _ = c.ft_on_transfer(acct("dumper.testnet"), U128(amt), sell_msg(0));
            assert!(c.get_launch(acct("tok.testnet")).unwrap().real_near.0 <= deposited, "sells cannot mint wNEAR");
        }
        assert_eq!(c.get_launch(acct("tok.testnet")).unwrap().real_near, U128(0), "the mega-dump floors the pot at 0, no underflow");
    }

    // ==================== END STRESS TESTS ====================
}


