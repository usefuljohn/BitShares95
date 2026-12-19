/*
 * Shared core for every dashboard tool: the chain registry (assets, pools, offers, flash funds,
 * nodes), pool/offer math, flash-fund selection and the operation builders. Pure functions only;
 * the engines (engines/*.js) build on it and are tested in Node against frozen chain snapshots.
 *
 * All amounts are BigInt in the asset's smallest unit. Chain objects may carry strings or numbers.
 *
 * Browser: exposes window.FC. Node: module.exports.
 */
(function (root, factory) {
    const pm = typeof require === "function" ? require("../../shared/pool-math.js") : root.PoolMath;
    if (typeof module === "object" && module.exports) module.exports = factory(pm);
    else root.FC = factory(pm);
})(typeof self !== "undefined" ? self : this, function (PoolMath) {
    "use strict";

    // ---------- registry ----------
    const NODES = [
        "wss://dex.iobanker.com/ws",
        "wss://api.bts.mobi",
        "wss://eu.nodes.bitshares.ws",
        "wss://api.dex.trading"
    ];

    const ID = {
        BTS: "1.3.0",
        USDT: "1.3.5589",          // XBTSX.USDT
        USDC: "1.3.5902",          // XBTSX.USDC
        BTC: "1.3.6637",           // BTWTY.BTC
        XBTSX_BTC: "1.3.4157",
        LP_BTS_BTC: "1.3.6638",    // share asset of pool 1.19.539
        LP_BTS_USDT: "1.3.5918",   // share asset of pool 1.19.48
        TWENTIX: "1.3.3291",
        LP_TWENTIX_USDC: "1.3.6235", // share asset of pool 1.19.248
        BITEUR: "1.3.120",         // bitEUR, a BTS-backed smartcoin (the EUR tab mints it)
        LP_BTS_EUR: "1.3.5935",    // share asset of pool 1.19.59
        LP_BTS_TWENTIX: "1.3.5773", // share asset of pool 1.19.0
        HONEST_USD: "1.3.5649",
        LP_HONEST_USD: "1.3.5901", // share asset of pool 1.19.43
        HONEST_XAU: "1.3.5651",
        LP_HONEST_XAU: "1.3.6608", // share asset of pool 1.19.523
        XBTSX_A: "1.3.6620",
        LP_BTS_A: "1.3.6626",      // share asset of pool 1.19.532
        IOB_XRP: "1.3.5537",       // ioBanker XRP
        LP_BTS_XRP: "1.3.6032",    // share asset of pool 1.19.133
        IOB_XLM: "1.3.6444",       // ioBanker XLM
        LP_BTS_XLM: "1.3.6445",    // share asset of pool 1.19.399
        XAUT: "1.3.6139",          // XBTSX.XAUT (Tether Gold via the XBTS gateway)
        LP_USDT_XAUT: "1.3.6520"   // share asset of pool 1.19.473
    };

    // `digits` is how many decimals the tools display; `short` is the label used in summaries.
    // `options` holds the market-fee settings pool swaps are charged (flags, market_fee_percent,
    // max_market_fee, extensions.taker_fee_percent), as on chain on 2026-10-31. The dashboard
    // refreshes them from the chain on every account load (applyAssetOptions).
    const A = (symbol, precision, digits, short, options = null) => {
        const obj = short ? { symbol, short, precision, digits } : { symbol, precision, digits };
        if (options) obj.options = options;
        return obj;
    };
    const MARKET_FEE = (flags, pct, max, taker) => {
        const o = { flags, market_fee_percent: pct, max_market_fee: max };
        if (taker !== undefined) o.extensions = { taker_fee_percent: taker };
        return o;
    };
    const ASSETS = {
        [ID.BTS]: A("BTS", 5, 2, null, MARKET_FEE(0, 0, "1000000000000000")),
        [ID.USDT]: A("XBTSX.USDT", 6, 2, "USDT", MARKET_FEE(71, 8, "10000000000000")),
        [ID.USDC]: A("XBTSX.USDC", 6, 2, "USDC", MARKET_FEE(7, 8, "1000000000000")),
        [ID.BTC]: A("BTWTY.BTC", 8, 8),
        [ID.XBTSX_BTC]: A("XBTSX.BTC", 8, 8, null, MARKET_FEE(7, 8, "1000000000000000")),
        [ID.LP_BTS_BTC]: A("BTWTY.BTCBTSLP", 8, 5),
        [ID.LP_BTS_USDT]: A("WANGZI.LPBTSXU", 5, 5),
        [ID.TWENTIX]: A("TWENTIX", 5, 5, null, MARKET_FEE(129, 0, "10000000000000", 20)),
        [ID.LP_TWENTIX_USDC]: A("TWENTIX.XUSDCLP", 5, 5),
        [ID.BITEUR]: A("EUR", 4, 2, "bitEUR", MARKET_FEE(131, 8, "1000000000000000", 12)),
        [ID.LP_BTS_EUR]: A("DEFI.BTSEUR", 4, 4),
        [ID.LP_BTS_TWENTIX]: A("TWENTIX.BTSPOOL", 5, 5),
        [ID.HONEST_USD]: A("HONEST.USD", 4, 4, null, MARKET_FEE(65, 0, "1000000000000000", 20)),
        [ID.LP_HONEST_USD]: A("HONEST.USDBTSMM", 6, 4),
        [ID.HONEST_XAU]: A("HONEST.XAU", 8, 6, null, MARKET_FEE(65, 0, "0", 20)),
        [ID.LP_HONEST_XAU]: A("HONEST.XAU2BTS", 0, 0),
        [ID.XBTSX_A]: A("XBTSX.A", 6, 6, null, MARKET_FEE(1, 10, "1000000000000")),
        [ID.LP_BTS_A]: A("ABITS.BTSXALP", 5, 5),
        [ID.IOB_XRP]: A("IOB.XRP", 4, 4, null, MARKET_FEE(7, 0, "1000000000000000")),
        [ID.LP_BTS_XRP]: A("IOB.BTSXRP", 5, 5),
        [ID.IOB_XLM]: A("IOB.XLM", 4, 4, null, MARKET_FEE(7, 0, "1000000000000000")),
        [ID.LP_BTS_XLM]: A("IOB.BTSXLM", 5, 5),
        [ID.XAUT]: A("XBTSX.XAUT", 6, 6, "XAUT", MARKET_FEE(1, 10, "100000000000")),
        [ID.LP_USDT_XAUT]: A("XBTSX.USDTXAUTLP", 5, 5)
    };

    const POOL = {
        BTS_USDT: "1.19.48",
        BTS_BTC: "1.19.539",
        USDC_USDT: "1.19.211",
        TWENTIX_USDC: "1.19.248",
        BTS_XBTSX_BTC: "1.19.58",
        BTS_EUR: "1.19.59",
        BTS_TWENTIX: "1.19.0",
        BTS_HONEST_USD: "1.19.43",
        BTS_HONEST_XAU: "1.19.523",
        BTS_XBTSX_A: "1.19.532",
        BTS_XRP: "1.19.133",
        BTS_XLM: "1.19.399",
        USDT_XAUT: "1.19.473"
    };

    const OFFER = { USDT: "1.21.542", USDC: "1.21.533", USDC_30D: "1.21.688", BITEUR: "1.21.674", XBTSX_A: "1.21.667", XAUT: "1.21.672", XRP: "1.21.670", BTC: "1.21.689" };

    // Offers per borrowed asset in fixed priority order: each is drawn down before the next is used.
    const OFFER_ORDER = { [ID.USDT]: [OFFER.USDT], [ID.USDC]: [OFFER.USDC, OFFER.USDC_30D], [ID.BITEUR]: [OFFER.BITEUR] };

    /*
     * SameT BTS funds every tool may flash-borrow from; max_bts caps how much is taken from a fund.
     * Flash fund policy (one rule for every tab): the lowest fee rate as read from the chain, then the
     * larger capacity.
     */
    const PREFER_OWN_FUNDS = false;
    // The flash fund picker's Auto choice, worded for the policy above
    const AUTO_FUND_LABEL = PREFER_OWN_FUNDS ? "Auto (own fund first, then lowest fee)" : "Auto (lowest fee first)";
    const FLASH_FUNDS = [
        { id: "1.20.29", label: "ops", max_bts: 155935 },
        { id: "1.20.23", label: "swap", max_bts: 1200000 },
        { id: "1.20.24", label: "fallback-primary" },
        { id: "1.20.12", label: "fallback-secondary" }
    ];

    const FEE_RATE_DENOM = 1000000n; // GRAPHENE_FEE_RATE_DENOM: credit offer and SameT fund fee rates

    // ---------- numbers & formatting ----------
    const big = (v) => BigInt(v || 0);
    const bigMax = (a, b) => (a > b ? a : b);
    const bigMin = (a, b) => (a < b ? a : b);
    const ceilDiv = (a, b) => (a + b - 1n) / b;

    const asset = (id) => ASSETS[id] || { symbol: id, precision: 5, digits: 5 };
    const label = (id) => asset(id).short || asset(id).symbol;
    const fixed = (amount, id, digits = asset(id).digits) => (Number(amount) / 10 ** asset(id).precision).toFixed(digits);
    const amt = (amount, id, digits) => `${fixed(amount, id, digits)} ${label(id)}`;
    /*
     * Exact decimal text -> smallest units, dropping digits beyond `precision` (no float rounding:
     * "0.57" at precision 4 is 5700n, where Math.floor(0.57 * 1e4) gives 5699). Takes "12", "12.5",
     * ".5", "1e-7" and a leading sign; null for anything else (empty text, junk).
     */
    function decimalUnits(text, precision) {
        const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?\s*$/.exec(String(text == null ? "" : text));
        if (!m || (!m[2] && !m[3])) return null;
        const digits = (m[2] || "") + (m[3] || "");
        const intLen = (m[2] || "").length + (m[4] ? parseInt(m[4], 10) : 0) + precision; // digits before the unit point
        const whole = intLen <= 0 ? "0" : intLen >= digits.length ? digits + "0".repeat(intLen - digits.length) : digits.slice(0, intLen);
        const units = BigInt(whole || "0");
        return m[1] === "-" ? -units : units;
    }

    // Like decimalUnits, but empty, invalid or zero text gives `fallback` (display units, e.g. 40 for 40 USDT).
    const parseAmount = (text, precision, fallback) => {
        const units = decimalUnits(text, precision);
        if (units !== null && /[1-9]/.test(String(text).replace(/[eE].*$/, ""))) return units;
        return decimalUnits(String(fallback == null ? 0 : fallback), precision);
    };
    const dynamicId = (assetId) => `2.3.${assetId.split(".")[2]}`;

    function parseChainTime(s) {
        return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s + "Z");
    }

    /*
     * Copies the market-fee settings of fetched asset objects (keyed by id) into ASSETS, so pool swaps
     * are charged what the chain charges today. Returns the ids whose settings changed.
     */
    function applyAssetOptions(objects) {
        const changed = [];
        for (const [id, obj] of Object.entries(objects || {})) {
            if (!ASSETS[id] || !obj || !obj.options) continue;
            const o = obj.options, ext = o.extensions || {};
            const next = { flags: Number(o.flags), market_fee_percent: Number(o.market_fee_percent), max_market_fee: String(o.max_market_fee) };
            if (ext.taker_fee_percent !== undefined && ext.taker_fee_percent !== null) next.extensions = { taker_fee_percent: Number(ext.taker_fee_percent) };
            if (JSON.stringify(next) !== JSON.stringify(ASSETS[id].options || null)) {
                ASSETS[id].options = next;
                changed.push(id);
            }
        }
        return changed;
    }

    // ---------- pools ----------
    // Reserve of `assetId` in `pool`, and of the other side.
    function reserves(pool, assetId) {
        return PoolMath.reserves(pool, assetId);
    }

    // Constant-product output for selling `amountIn` of `assetInId`, after the taker fee & market fees.
    function poolSwapOutput(pool, amountIn, assetInId, assets = ASSETS) {
        if (!pool) return 0n;
        const res = PoolMath.calculatePoolSwap(pool, amountIn, assetInId, 0n, assets);
        return res.expectedOut;
    }

    // Simulate a swap against a local pool copy, moving its reserves. Returns output amount.
    function applyPoolSwap(pool, amountIn, assetInId, assets = ASSETS) {
        if (!pool) return 0n;
        const res = PoolMath.calculatePoolSwap(pool, amountIn, assetInId, 0n, assets);
        const [inKey, outKey] = pool.asset_a === assetInId ? ["balance_a", "balance_b"] : ["balance_b", "balance_a"];
        pool[inKey] = (big(pool[inKey]) + res.poolReceives).toString();
        pool[outKey] = (big(pool[outKey]) - res.expectedOut).toString();
        return res.expectedOut;
    }

    // Amount of the pool's other asset matching `amount` of `assetId` at the pool ratio.
    function pairedAmount(pool, amount, assetId, roundUp = false) {
        return PoolMath.pairedAmount(pool, amount, assetId, roundUp);
    }

    // ---------- credit offers ----------
    // { base, quote } for `collateralId` (borrow `base` per `quote` collateral), or null if not accepted.
    function collateralRatio(offer, collateralId) {
        const entry = (offer.acceptable_collateral || []).find((e) => e[0] === collateralId);
        return entry ? { base: big(entry[1].base.amount), quote: big(entry[1].quote.amount) } : null;
    }

    // Collateral required to borrow `amount` (rounded up), or 0n if the offer doesn't accept it.
    function collateralFor(offer, collateralId, amount) {
        const r = collateralRatio(offer, collateralId);
        return r ? ceilDiv(amount * r.quote, r.base) : 0n;
    }

    // Why `offer` can't lend now ("disabled", "auto-disabled at ...", or with checkFunds "empty" /
    // "below its minimum deal"), or null when it can. `now` (Date) enables the auto-disable check.
    function offerInactiveReason(offer, now = null, checkFunds = false) {
        if (!offer) return "unavailable";
        if (offer.enabled === false) return "disabled";
        if (now && offer.auto_disable_time && parseChainTime(offer.auto_disable_time) <= now) return `auto-disabled at ${offer.auto_disable_time}`;
        if (checkFunds && big(offer.current_balance) <= 0n) return "empty";
        if (checkFunds && big(offer.current_balance) < big(offer.min_deal_amount)) return "below its minimum deal";
        return null;
    }

    // [borrow, requiredCollateral]: the most `collateralAmount` can borrow, capped by the offer's
    // balance and by `cap` when given. [0n, 0n] if the offer doesn't accept the collateral.
    function offerMaxBorrow(offer, collateralId, collateralAmount, cap = null) {
        const r = collateralRatio(offer, collateralId);
        if (!r) return [0n, 0n];
        let borrow = bigMin((collateralAmount * r.base) / r.quote, big(offer.current_balance));
        if (cap !== null) borrow = bigMin(borrow, cap);
        return [borrow, ceilDiv(borrow * r.quote, r.base)];
    }

    // offerMaxBorrow across `offers` in order, each pledging what the earlier ones left of `collateralAmount`.
    function offersMaxBorrow(offers, collateralId, collateralAmount, cap = null) {
        let borrow = 0n, col = 0n;
        for (const offer of offers) {
            const [b, c] = offerMaxBorrow(offer, collateralId, collateralAmount - col, cap === null ? null : cap - borrow);
            borrow += b;
            col += c;
        }
        return [borrow, col];
    }

    /*
     * Splits `amount` across `offers` in priority order as [{ offer, amount }], or null if it can't be placed.
     * Each leg fits its offer's balance and minimum deal; a remainder below the next offer's minimum is
     * topped up to that minimum by taking less from the offer before it.
     */
    function splitBorrow(offers, amount) {
        const legs = [];
        let rest = amount;
        for (let i = 0; i < offers.length && rest > 0n; i++) {
            const offer = offers[i], next = offers[i + 1];
            let take = bigMin(big(offer.current_balance), rest);
            if (next && take < rest && rest - take < big(next.min_deal_amount)) take = rest - big(next.min_deal_amount);
            if (take <= 0n || take < big(offer.min_deal_amount)) continue;
            legs.push({ offer, amount: take });
            rest -= take;
        }
        return rest === 0n ? legs : null;
    }

    // ---------- flash funds ----------
    // Usable BTS SameT funds in policy order (see FLASH_FUNDS), as {id, label, asset_type, cap, fee_rate,
    // own}, from the fetched fund objects (keyed by id).
    const flashFundsFrom = (objects) => FLASH_FUNDS.flatMap((spec, order) => {
        const fund = objects[spec.id];
        if (!fund || fund.asset_type !== ID.BTS) return [];
        let cap = big(fund.balance) - big(fund.unpaid_amount);
        if (spec.max_bts != null) cap = bigMin(cap, BigInt(spec.max_bts) * 100000n);
        return cap > 0n ? [{ id: fund.id, label: spec.label, asset_type: ID.BTS, cap, fee_rate: Number(fund.fee_rate), own: !!spec.own, order }] : [];
    }).sort((a, b) => (PREFER_OWN_FUNDS ? Number(b.own) - Number(a.own) : 0) || a.fee_rate - b.fee_rate || (a.cap === b.cap ? a.order - b.order : a.cap > b.cap ? -1 : 1))
        .map(({ order, ...f }) => f);

    const selectFlashFund = (funds, amount) => funds.find((f) => big(f.cap) >= amount) || null;
    const flashFeeFor = (amount, feeRate) => ceilDiv(amount * big(feeRate), FEE_RATE_DENOM);

    // ---------- operations ----------
    // Fees are placeholders; BeetVault sets them before signing.
    const FEE = () => ({ amount: "0", asset_id: ID.BTS });
    const asAmount = (amount, assetId) => ({ amount: amount.toString(), asset_id: assetId });

    const op = {
        callOrderUpdate: (account, collateral, collateralId, debt, debtId, tcr = null) => [3, {
            fee: FEE(), funding_account: account,
            delta_collateral: asAmount(collateral, collateralId),
            delta_debt: asAmount(debt, debtId),
            extensions: tcr === null ? {} : { target_collateral_ratio: Number(tcr) }
        }],
        poolDeposit: (account, pool, amounts) => [61, {
            fee: FEE(), account, pool: pool.id,
            amount_a: asAmount(amounts[pool.asset_a], pool.asset_a),
            amount_b: asAmount(amounts[pool.asset_b], pool.asset_b),
            extensions: []
        }],
        poolSwap: (account, poolId, sell, sellAsset, minReceive, receiveAsset) => [63, {
            fee: FEE(), account, pool: poolId,
            amount_to_sell: asAmount(sell, sellAsset),
            min_to_receive: asAmount(minReceive, receiveAsset),
            extensions: []
        }],
        flashBorrow: (borrower, fundId, amount, assetId = ID.BTS) => [67, { fee: FEE(), borrower, fund_id: fundId, borrow_amount: asAmount(amount, assetId), extensions: [] }],
        flashRepay: (account, fundId, amount, fundFee, assetId = ID.BTS) => [68, {
            fee: FEE(), account, fund_id: fundId,
            repay_amount: asAmount(amount, assetId),
            fund_fee: asAmount(fundFee, assetId),
            extensions: []
        }],
        creditBorrow: (borrower, offer, amount, collateral, collateralId) => [72, {
            fee: FEE(), borrower, offer_id: offer.id,
            borrow_amount: asAmount(amount, offer.asset_type),
            collateral: asAmount(collateral, collateralId),
            max_fee_rate: offer.fee_rate,
            min_duration_seconds: parseInt(offer.max_duration_seconds, 10),
            extensions: []
        }],
        creditRepay: (account, dealId, assetId, amount, creditFee) => [73, {
            fee: FEE(), account, deal_id: dealId,
            repay_amount: asAmount(amount, assetId),
            credit_fee: asAmount(creditFee, assetId),
            extensions: []
        }]
    };

    const OP_NAMES = { 3: "CallOrderUpdate", 61: "PoolDeposit", 63: "PoolSwap", 67: "FlashBorrow", 68: "FlashRepay", 72: "CreditBorrow", 73: "CreditRepay" };

    return {
        NODES, ID, ASSETS, POOL, OFFER, OFFER_ORDER, FLASH_FUNDS, PREFER_OWN_FUNDS, AUTO_FUND_LABEL, FEE_RATE_DENOM, OP_NAMES,
        big, bigMax, bigMin, ceilDiv,
        asset, label, fixed, amt, decimalUnits, parseAmount, applyAssetOptions, dynamicId, parseChainTime,
        reserves, poolSwapOutput, applyPoolSwap, pairedAmount,
        collateralRatio, collateralFor, offerInactiveReason, offerMaxBorrow, offersMaxBorrow, splitBorrow,
        flashFundsFrom, selectFlashFund, flashFeeFor,
        op, PoolMath
    };
});
