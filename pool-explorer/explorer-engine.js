/*
 * Pool Explorer engine: pool metrics, LP positions and the two-leg swap through BTS for pool-explorer/.
 *
 * Chain amounts stay BigInt from the node to the operation; floats are only for display. Swap output
 * comes from shared/pool-math.js, which follows liquidity_pool_exchange_evaluator to the unit.
 * Values are in BTS, priced by each token's own BTS pool, so the app needs no outside price API.
 *
 * Browser: exposes window.ExplorerEngine (load ../shared/pool-math.js first). Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = factory(require("../shared/pool-math.js"));
    } else {
        root.ExplorerEngine = factory(root.PoolMath);
    }
})(typeof self !== "undefined" ? self : this, function (PM) {
    "use strict";

    const BTS_ID = "1.3.0";
    const BTS_PRECISION = 5;

    // `pool` is the token's BTS pool: its reference price and its swap leg
    const TOKENS = {
        XRP: { assetId: "1.3.5537", symbol: "IOB.XRP", precision: 4, pool: "1.19.133" },
        XLM: { assetId: "1.3.6444", symbol: "IOB.XLM", precision: 4, pool: "1.19.399" },
        BTC: { assetId: "1.3.6637", symbol: "BTWTY.BTC", precision: 8, pool: "1.19.539" }
    };

    // Every pool shown, under the token that values it. To add one, add a row: assets, precisions,
    // fees and share supply all come from the chain.
    const POOLS = [
        { id: "1.19.133", token: "XRP" }, // BTS / IOB.XRP
        { id: "1.19.44", token: "XRP" },  // TWENTIX / IOB.XRP
        { id: "1.19.394", token: "XRP" }, // IOB.XRP / HONEST.MONEY
        { id: "1.19.399", token: "XLM" }, // BTS / IOB.XLM
        { id: "1.19.434", token: "XLM" }, // HONEST.MONEY / IOB.XLM
        { id: "1.19.464", token: "XLM" }, // BTWTY / IOB.XLM
        { id: "1.19.539", token: "BTC" }  // BTS / BTWTY.BTC
    ];

    const LOSS_WARN_PCT = 3;     // shown in amber
    const LOSS_CONFIRM_PCT = 10; // the page asks for a tick before it hands over the request

    // ---------- amounts ----------
    const toNum = (units, precision) => Number(units) / 10 ** precision;

    // Decimal text to BigInt units, or { error }. Extra decimals are refused, never cut silently.
    function parseAmount(text, precision) {
        const s = String(text == null ? "" : text).trim();
        if (!s) return { error: "Enter an amount" };
        const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
        if (!m || (!m[1] && !m[2])) return { error: "Use a plain number, like 12.5" };
        const frac = (m[2] || "").replace(/0+$/, "");
        if (frac.length > precision) return { error: `This asset allows at most ${precision} decimals` };
        const units = BigInt((m[1] || "0") + frac.padEnd(precision, "0"));
        return units > 0n ? { units } : { error: "Amount must be more than zero" };
    }

    // BigInt units to exact decimal text, trailing zeros dropped
    function formatUnits(units, precision, { group = false } = {}) {
        const s = String(units).padStart(precision + 1, "0");
        let whole = s.slice(0, s.length - precision);
        const frac = s.slice(s.length - precision).replace(/0+$/, "");
        if (group) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        return whole + (frac ? "." + frac : "");
    }

    // ---------- pools ----------
    // BTS per 1 token from the token's BTS pool, or null when that pool is missing or empty
    function tokenPrice(token, pools) {
        const t = TOKENS[token], pool = pools[t.pool];
        if (!PM.poolHas(pool, BTS_ID) || !PM.poolHas(pool, t.assetId)) return null;
        const [bts, amount] = PM.reserves(pool, BTS_ID);
        return bts > 0n && amount > 0n ? toNum(bts, BTS_PRECISION) / toNum(amount, t.precision) : null;
    }

    /*
     * One pool for display. TVL is 2 x the token side. 24 h figures come from the node's own pool
     * statistics (get_liquidity_pools with_statistics) and are null when the node doesn't send them.
     * aprPct is the last day's pool fees x 365 / TVL: simple, not compounded.
     */
    function poolView(def, pools, assets) {
        const pool = pools[def.id], tokenId = TOKENS[def.token].assetId;
        if (!pool || !PM.poolHas(pool, tokenId)) return null;
        const a = assets[pool.asset_a], b = assets[pool.asset_b];
        if (!a || !b) return null;

        const isA = pool.asset_a === tokenId;
        const amountA = toNum(pool.balance_a, a.precision), amountB = toNum(pool.balance_b, b.precision);
        const [tokenAmt, otherAmt] = isA ? [amountA, amountB] : [amountB, amountA];
        const empty = !(amountA > 0 && amountB > 0);
        const bts = tokenPrice(def.token, pools);
        const inBts = v => (bts === null || v === null ? null : v * bts);
        const tvl = 2 * tokenAmt;

        let volume = null, fees = null;
        const st = pool.statistics;
        if (st && !empty) {
            const side = (key, onA) => onA
                ? toNum(PM.big(st[key + "_a"]), a.precision)
                : toNum(PM.big(st[key + "_b"]), b.precision);
            volume = side("_24h_exchange_a2b_amount", isA) + side("_24h_exchange_b2a_amount", isA);
            fees = side("_24h_exchange_fee", isA) + side("_24h_exchange_fee", !isA) * tokenAmt / otherAmt;
        }

        return {
            id: def.id, token: def.token, a, b, empty,
            balanceA: PM.big(pool.balance_a), balanceB: PM.big(pool.balance_b),
            other: isA ? b : a,
            otherPerToken: empty ? null : otherAmt / tokenAmt,
            feePct: Number(pool.taker_fee_percent || 0) / 100,
            tvlToken: tvl, tvlBts: inBts(tvl),
            volumeBts: inBts(volume), feesBts: inBts(fees),
            aprPct: fees === null || tvl <= 0 ? null : fees * 365 / tvl * 100
        };
    }

    /*
     * What `shares` units redeem for, as liquidity_pool_withdraw_evaluator pays them: each side
     * rounded down, less the pool's withdrawal fee; the last holder takes everything, fee-free.
     */
    function position(pool, shares, supply) {
        shares = PM.big(shares);
        supply = PM.big(supply);
        if (shares <= 0n || supply <= 0n) return null;
        const pay = balance => {
            if (shares >= supply) return PM.big(balance);
            const gross = shares * PM.big(balance) / supply;
            return gross - gross * PM.big(pool.withdrawal_fee_percent || 0) / PM.PERCENT_100;
        };
        return { payA: pay(pool.balance_a), payB: pay(pool.balance_b), sharePct: Number(shares) / Number(supply) * 100 };
    }

    // ---------- swap ----------
    /*
     * from -> BTS -> to, both legs in one transaction. Leg 2 sells only what leg 1 guarantees, so it
     * can't run short of BTS when leg 1 fills below its estimate; the rest of leg 1 stays in the
     * account as BTS (`leftover`). lossPct is the whole route against both pools' spot prices, fees
     * included.
     */
    function quoteSwap({ from, to, units, slippageBps, pools, assets }) {
        if (from === to) return { error: "Choose two different assets" };
        const route = [
            { pool: pools[TOKENS[from].pool], sellId: TOKENS[from].assetId, buyId: BTS_ID },
            { pool: pools[TOKENS[to].pool], sellId: BTS_ID, buyId: TOKENS[to].assetId }
        ];
        const legs = [];
        let amountIn = PM.big(units), kept = 1;
        for (const { pool, sellId, buyId } of route) {
            if (!PM.poolHas(pool, sellId) || !PM.poolHas(pool, buyId)) return { error: "Pool data hasn't loaded" };
            const [balIn, balOut] = PM.reserves(pool, sellId);
            if (balIn <= 0n || balOut <= 0n) return { error: `Pool ${pool.id} is empty` };
            const q = PM.calculatePoolSwap(pool, amountIn, sellId, 0n, assets);
            const min = q.expectedOut * BigInt(10000 - slippageBps) / 10000n;
            if (min <= 0n) return { error: "Amount is too small: a leg would round down to nothing" };
            kept *= Number(q.expectedOut) / (Number(amountIn) * Number(balOut) / Number(balIn));
            legs.push({
                poolId: pool.id, sell: assets[sellId], buy: assets[buyId],
                amountIn, expected: q.expectedOut, min,
                feePct: q.takerFeeBps / 100, impactPct: q.priceImpactBps / 100
            });
            amountIn = min;
        }
        return {
            legs, expected: legs[1].expected, min: legs[1].min,
            leftover: legs[0].expected - legs[0].min,
            lossPct: Math.max(0, (1 - kept) * 100)
        };
    }

    // The quote as two liquidity_pool_exchange operations (63); BeetVault sets the fees
    function swapOps(quote, accountId) {
        return quote.legs.map(leg => [63, {
            fee: { amount: "0", asset_id: BTS_ID },
            account: accountId,
            pool: leg.poolId,
            amount_to_sell: { amount: String(leg.amountIn), asset_id: leg.sell.id },
            min_to_receive: { amount: String(leg.min), asset_id: leg.buy.id },
            extensions: []
        }]);
    }

    return {
        BTS_ID, TOKENS, POOLS, LOSS_WARN_PCT, LOSS_CONFIRM_PCT,
        toNum, parseAmount, formatUnits, tokenPrice, poolView, position, quoteSwap, swapOps
    };
});
