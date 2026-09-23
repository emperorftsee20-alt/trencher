// FastLaunch router — stage 1C: creator + protocol fee claims on top of the 1B skim.
// A buy is routed through the router: the buyer sends wNEAR here via ft_transfer_call; the
// router skims a flat 1% trading fee, books 90% to the launch (creator/buyback/holder pool)
// and 10% to the protocol, then forwards the remaining 99% wNEAR into the launch's Rhea/Ref
// DCL pool to execute the swap. A resolution callback (`on_swap`) then returns the correct
// wNEAR refund to the buyer: nothing on a clean swap, and — if the swap did not execute — the
// full amount, with the just-booked fee unbooked. This keeps NEP-141 refund semantics intact so
// a failed buy is never charged and the router is never drained. All fee bookkeeping is in
// wNEAR yocto.
//
// 1C adds accounting + payout: the launch's 90% pool cut is split at booking time into three
// accruals — creator / buyback / holder — by the launch's immutable FeeSplit. `claim_creator_fees`
// pays the creator their `creator` accrual in wNEAR; `claim_protocol_fees` pays the owner the
// protocol cut. Both use the zero-then-restore-on-failure withdraw pattern. The buyback and
// holder accruals are parked here until 1D (buyback&burn) and 1E (holder rewards) spend them.
//
// This 1% is layered ON TOP of the DEX pool's own fee (e.g. 0.2% on tier 2000) — the two are
// independent.
use near_sdk::json_types::U128;
use near_sdk::serde_json::json;
use near_sdk::store::IterableMap;
use near_sdk::{
    env, near, require, AccountId, BorshStorageKey, Gas, NearToken, PanicOnDefault, Promise,
    PromiseError, PromiseOrValue,
};

pub type TokenId = AccountId;

/// wNEAR (testnet). The trading fee is always charged in wNEAR on the buy side.
const WNEAR: &str = "wrap.testnet";
/// Rhea/Ref concentrated-liquidity DEX (testnet) that holds each launch's pool.
const DCL: &str = "dclv2.ref-dev.testnet";
/// Flat trading fee in basis points. 100 = 1%.
const FEE_BPS: u128 = 100;
/// Gas reserved for the forwarded DCL swap (ft_transfer_call into the DEX).
const GAS_FOR_SWAP: Gas = Gas::from_tgas(90);
/// Gas for the swap-resolution callback (books the fee on success / refunds on failure).
const GAS_FOR_SWAP_CB: Gas = Gas::from_tgas(20);
/// Gas for a wNEAR ft_transfer payout leg of a claim.
const GAS_FOR_FT_TRANSFER: Gas = Gas::from_tgas(15);
/// Gas for the claim resolution callback (restores the accrual if the payout failed).
const GAS_FOR_CLAIM_CB: Gas = Gas::from_tgas(15);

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

#[near(serializers = [borsh, json])]
#[derive(Clone)]
pub struct LaunchInfo {
    pub token_id: TokenId,
    pub creator: AccountId,
    pub name: String,
    pub symbol: String,
    pub pool_id: Option<String>,
    pub split: FeeSplit,
    pub socials: Socials,
    /// Lifetime trading fees routed to this launch's pool, in wNEAR yocto.
    pub fees_collected: U128,
    pub created_at: u64,
}

/// Buy intent the router expects in the ft_transfer_call `msg` on wNEAR.
#[near(serializers = [json])]
pub struct SwapMsg {
    pub token_id: TokenId,
    pub pool_id: String,
    pub min_output_amount: U128,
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

/// The 1B on-chain layout, used only to migrate state into 1C (which adds `accruals`).
/// `LaunchInfo` is unchanged between 1B and 1C, so the launch registry deserializes as-is.
#[near(serializers = [borsh])]
struct OldContract {
    owner_id: AccountId,
    protocol_bps: u16,
    protocol_fees: U128,
    launches: IterableMap<TokenId, LaunchInfo>,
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

    /// Upgrade 1B → 1C state in place. Run as the init call of the upgrade deploy; keeps the
    /// existing launch registry + protocol_fees and just seeds the new empty `accruals` map.
    #[private]
    #[init(ignore_state)]
    pub fn migrate() -> Self {
        let old: OldContract = env::state_read().expect("no state to migrate");
        Self {
            owner_id: old.owner_id,
            protocol_bps: old.protocol_bps,
            protocol_fees: old.protocol_fees,
            launches: old.launches,
            accruals: IterableMap::new(StorageKey::Accruals),
        }
    }

    /// Record a launch's immutable parameters. **Owner-gated:** only the protocol owner (the
    /// launch orchestrator) may register, so nobody can squat a `token_id` and assign themselves
    /// as `creator` to siphon its routed fees. The fee split is fixed here and can never be
    /// changed — there is deliberately no setter. A token can only be registered once.
    pub fn register_launch(
        &mut self,
        token_id: TokenId,
        creator: AccountId,
        name: String,
        symbol: String,
        pool_id: Option<String>,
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
        let info = LaunchInfo {
            token_id: token_id.clone(),
            creator,
            name,
            symbol,
            pool_id,
            split: FeeSplit { creator_bps, buyback_bps, holder_bps },
            socials: socials.unwrap_or_default(),
            fees_collected: U128(0),
            created_at: env::block_timestamp(),
        };
        self.launches.insert(token_id, info);
    }

    // ---------- trading (stage 1B) ----------

    /// NEP-141 receiver hook. The buyer sends wNEAR here via `ft_transfer_call` on
    /// wrap.testnet with `msg` = a JSON SwapMsg. We skim the flat 1% fee, book the 90/10
    /// split (launch pool vs protocol), and forward the remaining wNEAR into the launch's
    /// DCL pool to execute the buy. The returned promise resolves — via `on_swap` — to the
    /// wNEAR to refund the buyer, so the fee is only kept when the swap actually executes.
    pub fn ft_on_transfer(
        &mut self,
        sender_id: AccountId,
        amount: U128,
        msg: String,
    ) -> PromiseOrValue<U128> {
        require!(
            env::predecessor_account_id().as_str() == WNEAR,
            "only wNEAR is accepted"
        );
        let m: SwapMsg = near_sdk::serde_json::from_str(&msg).expect("invalid swap msg");
        require!(self.launches.contains_key(&m.token_id), "unknown launch token");

        let amount_in = amount.0;
        let fee = amount_in * FEE_BPS / 10_000;
        let protocol_cut = fee * self.protocol_bps as u128 / 10_000;
        let pool_cut = fee - protocol_cut;
        let swap_amount = amount_in - fee;

        // book the fees — held as wNEAR by the router until claim/buyback/reward payout.
        self.protocol_fees = U128(self.protocol_fees.0 + protocol_cut);
        let split = self.launches.get(&m.token_id).unwrap().split.clone();
        let launch = self.launches.get_mut(&m.token_id).unwrap();
        launch.fees_collected = U128(launch.fees_collected.0 + pool_cut);

        // split the launch's 90% pool cut into the three immutable accrual buckets. The holder
        // bucket takes the remainder so rounding never leaks yocto out of the pool cut.
        let creator_part = pool_cut * split.creator_bps as u128 / 10_000;
        let buyback_part = pool_cut * split.buyback_bps as u128 / 10_000;
        let holder_part = pool_cut - creator_part - buyback_part;
        let mut accr = self.accruals.get(&m.token_id).cloned().unwrap_or_else(Accrual::zero);
        accr.creator = U128(accr.creator.0 + creator_part);
        accr.buyback = U128(accr.buyback.0 + buyback_part);
        accr.holder = U128(accr.holder.0 + holder_part);
        self.accruals.insert(m.token_id.clone(), accr);

        // forward the remaining wNEAR into the launch's DCL pool to execute the swap.
        let swap_msg = json!({
            "Swap": {
                "pool_ids": [m.pool_id],
                "output_token": m.token_id,
                "min_output_amount": m.min_output_amount,
            }
        })
        .to_string();
        let args = json!({
            "receiver_id": DCL,
            "amount": U128(swap_amount),
            "msg": swap_msg,
        })
        .to_string()
        .into_bytes();
        let swap = Promise::new(WNEAR.parse().unwrap()).function_call(
            "ft_transfer_call".to_string(),
            args,
            NearToken::from_yoctonear(1),
            GAS_FOR_SWAP,
        );

        // Resolve the swap: on success keep the booked fee and refund the buyer any wNEAR the
        // DEX didn't consume; if the DEX rejected the swap (nothing swapped) unbook the fee and
        // refund the buyer in full. The value this promise chain resolves to is what wNEAR's
        // ft_resolve_transfer refunds to the buyer — so ft_on_transfer never returns the raw DCL
        // used-amount (which would invert NEP-141 refund semantics and drain the router).
        PromiseOrValue::Promise(swap.then(
            Self::ext(env::current_account_id())
                .with_static_gas(GAS_FOR_SWAP_CB)
                .on_swap(m.token_id, sender_id, amount, U128(fee), U128(swap_amount)),
        ))
    }

    /// Resolve a routed buy. The `#[callback_result]` carries the DCL `ft_transfer_call`
    /// result, whose Ok value is the wNEAR the DEX *used*: `swap_amount` on a full swap, `0`
    /// when the DEX rejected it (min-output not met, no pool), and the unused remainder is
    /// already back in the router. Returns the wNEAR to refund the buyer:
    ///   - swap executed (`used > 0`): keep the booked fee, refund only the unused remainder.
    ///   - nothing swapped (`used == 0`) or the transfer leg failed: unbook the fee and refund
    ///     the whole `amount` — a failed buy is never charged and never leaves wNEAR stranded.
    /// wNEAR caps the refund at the router's real balance, so this can never over-pay a buyer.
    #[private]
    pub fn on_swap(
        &mut self,
        token_id: TokenId,
        buyer: AccountId,
        amount: U128,
        fee: U128,
        swap_amount: U128,
        #[callback_result] res: Result<U128, PromiseError>,
    ) -> U128 {
        // `buyer` is retained for stage 1B-2b, which forwards the bought token (delivered by the
        // DEX to this router) on to the buyer; that leg needs a live pool to build and verify.
        let _ = &buyer;
        match res {
            Ok(used) if used.0 > 0 => U128(swap_amount.0.saturating_sub(used.0)),
            _ => {
                self.unbook_fee(&token_id, fee.0);
                amount
            }
        }
    }

    /// Reverse one buy's booked fee (protocol cut + the launch's three accrual buckets),
    /// recomputed with the same formulas used at booking so the reversal is exact. Called only
    /// from `on_swap` when the swap did not execute. Saturating subtraction is defensive: within
    /// a single transaction nothing can spend the just-booked fee before this runs.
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

    // ---------- views ----------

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

    /// A 70/20/10 launch registered by `owner`, token `tok`, creator `creator`.
    fn with_launch(owner: &str, tok: &str, creator: &str) -> Contract {
        let mut c = new_contract(owner);
        c.register_launch(
            acct(tok),
            acct(creator),
            "Test".into(),
            "TST".into(),
            Some("pool.0".into()),
            7000,
            2000,
            1000,
            None,
        );
        c
    }

    // PLACEHOLDER_TESTS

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
        assert_eq!(info.split.creator_bps, 7000);
        assert_eq!(info.split.buyback_bps, 2000);
        assert_eq!(info.split.holder_bps, 1000);
        assert_eq!(info.fees_collected, U128(0));
        // no accrual until the first routed buy
        assert!(c.get_accrual(acct("tok.testnet")).is_none());
    }

    #[test]
    #[should_panic(expected = "launch already registered")]
    fn register_launch_rejects_duplicate() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        c.register_launch(
            acct("tok.testnet"),
            acct("creator.testnet"),
            "Test".into(),
            "TST".into(),
            None,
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
            None,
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
            None,
            10000,
            0,
            0,
            None,
        );
    }

    // PLACEHOLDER_TRADE

    fn swap_msg(tok: &str, pool: &str) -> String {
        json!({ "token_id": tok, "pool_id": pool, "min_output_amount": U128(0) }).to_string()
    }

    #[test]
    fn ft_on_transfer_skims_and_books_90_10_split() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR); // buy arrives as wNEAR routed through the router
        let _ = c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            swap_msg("tok.testnet", "pool.0"),
        );
        // fee = 1% of 1_000_000 = 10_000; protocol 10% = 1_000; pool 90% = 9_000
        assert_eq!(c.get_protocol_fees(), U128(1_000));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.fees_collected, U128(9_000));
        // pool cut split 70/20/10
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(6_300));
        assert_eq!(a.buyback, U128(1_800));
        assert_eq!(a.holder, U128(900));
    }

    #[test]
    fn ft_on_transfer_accrues_across_multiple_buys() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        for _ in 0..3 {
            let _ = c.ft_on_transfer(
                acct("buyer.testnet"),
                U128(1_000_000),
                swap_msg("tok.testnet", "pool.0"),
            );
        }
        assert_eq!(c.get_protocol_fees(), U128(3_000));
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(18_900));
    }

    #[test]
    fn holder_bucket_absorbs_rounding_remainder() {
        // split that does not divide the pool cut evenly: 3333/3333/3334
        let mut c = new_contract("owner.testnet");
        c.register_launch(
            acct("tok.testnet"),
            acct("creator.testnet"),
            "Test".into(),
            "TST".into(),
            Some("pool.0".into()),
            3333,
            3333,
            3334,
            None,
        );
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            swap_msg("tok.testnet", "pool.0"),
        );
        // pool cut 9_000: creator=2_999, buyback=2_999, holder=remainder 3_002; sum == 9_000
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(2_999));
        assert_eq!(a.buyback, U128(2_999));
        assert_eq!(a.holder, U128(3_002));
        assert_eq!(a.creator.0 + a.buyback.0 + a.holder.0, 9_000);
    }

    #[test]
    #[should_panic(expected = "only wNEAR is accepted")]
    fn ft_on_transfer_rejects_non_wnear() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor("evil.testnet");
        let _ = c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            swap_msg("tok.testnet", "pool.0"),
        );
    }

    #[test]
    #[should_panic(expected = "unknown launch token")]
    fn ft_on_transfer_rejects_unknown_token() {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            swap_msg("ghost.testnet", "pool.0"),
        );
    }

    // amount=1_000_000 → fee=10_000, swap_amount=990_000 (matches the booking tests above).
    #[test]
    fn on_swap_full_swap_keeps_fee_and_refunds_nothing() {
        let mut c = funded(); // fee already booked by ft_on_transfer
        set_self_callback();
        let refund = c.on_swap(
            acct("tok.testnet"),
            acct("buyer.testnet"),
            U128(1_000_000),
            U128(10_000),
            U128(990_000),
            Ok(U128(990_000)), // DEX used the whole swap amount
        );
        assert_eq!(refund, U128(0)); // nothing to refund on a clean swap
        // fee stays booked
        assert_eq!(c.get_protocol_fees(), U128(1_000));
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(6_300));
        assert_eq!(a.buyback, U128(1_800));
        assert_eq!(a.holder, U128(900));
    }

    #[test]
    fn on_swap_partial_swap_refunds_only_the_unused_remainder() {
        let mut c = funded();
        set_self_callback();
        let refund = c.on_swap(
            acct("tok.testnet"),
            acct("buyer.testnet"),
            U128(1_000_000),
            U128(10_000),
            U128(990_000),
            Ok(U128(980_000)), // DEX used 980_000, refunded 10_000 back to the router
        );
        assert_eq!(refund, U128(10_000)); // only the unused wNEAR goes back to the buyer
        assert_eq!(c.get_protocol_fees(), U128(1_000)); // fee still kept
    }

    #[test]
    fn on_swap_rejected_unbooks_fee_and_refunds_full_amount() {
        let mut c = funded();
        set_self_callback();
        let refund = c.on_swap(
            acct("tok.testnet"),
            acct("buyer.testnet"),
            U128(1_000_000),
            U128(10_000),
            U128(990_000),
            Ok(U128(0)), // DEX rejected the swap (no pool / min-output) → nothing swapped
        );
        assert_eq!(refund, U128(1_000_000)); // buyer made whole
        // fee fully unbooked — a failed buy is never charged
        assert_eq!(c.get_protocol_fees(), U128(0));
        let info = c.get_launch(acct("tok.testnet")).unwrap();
        assert_eq!(info.fees_collected, U128(0));
        let a = c.get_accrual(acct("tok.testnet")).unwrap();
        assert_eq!(a.creator, U128(0));
        assert_eq!(a.buyback, U128(0));
        assert_eq!(a.holder, U128(0));
    }

    #[test]
    fn on_swap_failed_transfer_leg_unbooks_and_refunds_full_amount() {
        let mut c = funded();
        set_self_callback();
        let refund = c.on_swap(
            acct("tok.testnet"),
            acct("buyer.testnet"),
            U128(1_000_000),
            U128(10_000),
            U128(990_000),
            Err(PromiseError::Failed), // the ft_transfer_call leg itself failed
        );
        assert_eq!(refund, U128(1_000_000));
        assert_eq!(c.get_protocol_fees(), U128(0));
        assert_eq!(c.get_accrual(acct("tok.testnet")).unwrap().creator, U128(0));
    }

    // PLACEHOLDER_CLAIM
    /// register + one 1_000_000 buy, leaving creator=6_300, protocol=1_000 accrued.
    fn funded() -> Contract {
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            swap_msg("tok.testnet", "pool.0"),
        );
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
        let mut c = with_launch("owner.testnet", "tok.testnet", "creator.testnet");
        set_predecessor(WNEAR);
        let _ = c.ft_on_transfer(
            acct("buyer.testnet"),
            U128(1_000_000),
            swap_msg("tok.testnet", "pool.0"),
        );
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // drains creator bucket
        let _ = c.claim_creator_fees(acct("tok.testnet")); // now empty -> panics
    }

    #[test]
    fn failed_creator_payout_restores_accrual() {
        let mut c = funded();
        set_predecessor("creator.testnet");
        let _ = c.claim_creator_fees(acct("tok.testnet")); // zeroes to 0
        // simulate the wNEAR transfer failing: the private callback restores the bucket
        let ctx = VMContextBuilder::new()
            .current_account_id(acct("router.testnet"))
            .predecessor_account_id(acct("router.testnet"))
            .build();
        testing_env!(ctx);
        c.on_creator_claim(acct("tok.testnet"), U128(6_300), Err(PromiseError::Failed));
        assert_eq!(c.get_accrual(acct("tok.testnet")).unwrap().creator, U128(6_300));
    }

    #[test]
    fn claim_protocol_fees_owner_only_and_zeroes() {
        let mut c = funded();
        // non-owner rejected
        set_predecessor("creator.testnet");
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            c.claim_protocol_fees()
        }));
        assert!(caught.is_err(), "non-owner must not claim protocol fees");
        // owner drains
        set_predecessor("owner.testnet");
        let _ = c.claim_protocol_fees();
        assert_eq!(c.get_protocol_fees(), U128(0));
    }
}

