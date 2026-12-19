/*
 * Margin Guard engine: the logged-in account's BTS-backed margin positions, and a plan that spreads
 * liquid BTS across them as extra collateral in one transaction (one call_order_update, op 3, per
 * position, with delta_debt 0).
 *
 * Margin-call line: the chain margin-calls a position once collateral / debt is at or below the asset's
 * current_maintenance_collateralization, which is derived from median_feed (not current_feed, which an
 * individual-settlement fund can move). Collateral ratios are shown against median_feed for the same
 * reason. "Level" below is (collateral / debt) / that line: 1.0 is the margin-call line, and
 * 1 - 1/level is how far BTS can fall against the debt asset before the position is called.
 *
 * Plans:
 *   even    raise the weakest positions to one common level (water-filling), which maximises the
 *           lowest level reached for the BTS spent
 *   target  bring positions up to a collateral ratio, weakest first, until the BTS runs out
 *
 * Every call_order_update replaces the position's target_collateral_ratio, so each op carries the
 * existing one forward (omitting it would delete it), or sets it to the asset's MCR when the plan asks.
 *
 * Target collateral ratio (BSIP-31): when a position is margin-called, the chain buys back only enough
 * debt to lift it to max(TCR, MCR), paying at worst MSSR x feed in collateral (margin call fee included).
 * With no TCR it buys back the whole debt. So the share of the debt a call takes is
 * (T - CR) / (T - MSSR) with T = max(TCR, MCR): a TCR at MCR keeps that to the shortfall, a TCR above MCR
 * adds a slice on every call. The chain uses MCR on its own whenever MCR rises above the TCR; a TCR
 * above MCR (an old TCR after MCR fell, say) is flagged so the plan can reset it.
 *
 * Pure functions over chain objects. Browser: window.MarginEngine. Node: module.exports.
 */
(function (root, factory) {
    const lib = factory();
    if (typeof module === "object" && module.exports) {
        module.exports = lib;
    } else {
        root.MarginEngine = lib;
    }
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";

    const BTS = "1.3.0";
    const BTS_PRECISION = 5;
    const UNIT = 100000n;                          // 1 BTS
    const DEFAULT_MIN_COLLATERAL = 1000000n * UNIT; // positions shown from 1,000,000 BTS collateral
    const BTS_FEE_RESERVE = 100n * UNIT;           // left in the wallet for network fees, as the other apps do
    const MIN_TOPUP = 1n * UNIT;                   // smaller top-ups cost more in fees than they add
    const WARN_LEVEL = 1.05;                       // a plan ending under 5% headroom is flagged
    const CALL_OVERSHOOT = 1.01;                   // "a call sells" figures assume the feed ends 1% past the call line
    const TARGET_OVER_MCR = 1.5;                   // the "up to CR" default: 1.5 x the highest MCR shown

    const big = (v) => {
        if (typeof v === "bigint") return v;
        if (v === null || v === undefined || v === "") return 0n;
        return BigInt(String(v));
    };

    // ---------- amounts ----------
    // BigInt units -> "1,234.56789": all decimals with trailing zeros trimmed, or rounded half up to `digits`
    function formatUnits(units, precision, { digits = null, group = true } = {}) {
        const neg = units < 0n;
        let v = neg ? -units : units;
        let places = precision;
        if (digits !== null && digits < precision) {
            const drop = 10n ** BigInt(precision - digits);
            v = (v + drop / 2n) / drop;
            places = digits;
        }
        const scale = 10n ** BigInt(places);
        let frac = places ? (v % scale).toString().padStart(places, "0") : "";
        if (digits === null) frac = frac.replace(/0+$/, "");
        let whole = (v / scale).toString();
        if (group) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        return (neg && v > 0n ? "-" : "") + whole + (frac ? "." + frac : "");
    }

    // "1,000,000.5" -> { ok, units } in `precision` decimals
    function parseAmount(text, precision = BTS_PRECISION) {
        const s = String(text || "").replace(/[\s,_]/g, "");
        if (!s) return { ok: false, error: "Enter an amount" };
        if (!/^\d*\.?\d*$/.test(s) || s === ".") return { ok: false, error: "Not a number" };
        const [w, f = ""] = s.split(".");
        if (f.length > precision) return { ok: false, error: `At most ${precision} decimals` };
        return { ok: true, units: BigInt(w || "0") * 10n ** BigInt(precision) + BigInt((f + "0".repeat(precision)).slice(0, precision) || "0") };
    }

    const toNum = (units, precision) => Number(units) / 10 ** precision;

    // ---------- prices ----------
    // A chain price as BTS units per debt unit { bts, debt } (BigInt), or null
    function btsPerDebt(price, debtId) {
        if (!price || !price.base || !price.quote) return null;
        const b = { id: price.base.asset_id, amount: big(price.base.amount) };
        const q = { id: price.quote.asset_id, amount: big(price.quote.amount) };
        if (b.amount <= 0n || q.amount <= 0n) return null;
        if (b.id === BTS && q.id === debtId) return { bts: b.amount, debt: q.amount };
        if (q.id === BTS && b.id === debtId) return { bts: q.amount, debt: b.amount };
        return null;
    }

    const ratio = (p) => Number(p.bts) / Number(p.debt); // BTS units per debt unit, as a Number

    // The feed the chain margin-calls against, and its ratios
    function feedOf(bitasset, debtId) {
        const feed = bitasset.median_feed || bitasset.current_feed;
        const settle = feed && btsPerDebt(feed.settlement_price, debtId);
        if (!settle) return null;
        const mcrMilli = Number(feed.maintenance_collateral_ratio);
        // The margin-call line straight from the chain when it reports one, else feed x MCR
        const line = btsPerDebt(bitasset.current_maintenance_collateralization, debtId)
            || { bts: settle.bts * BigInt(mcrMilli), debt: settle.debt * 1000n };
        return {
            settle, line,
            mcrMilli,
            mcr: mcrMilli / 1000,
            mssr: Number(feed.maximum_short_squeeze_ratio) / 1000,
            icr: Number(feed.initial_collateral_ratio || mcrMilli) / 1000
        };
    }

    const parseChainTime = (s) => (s ? Date.parse(/[zZ]$/.test(s) ? s : s + "Z") : NaN);

    // ---------- positions ----------
    /*
     * callOrders: get_call_orders_by_account rows. assets / bitassets: chain objects keyed by id.
     * now: Date or ms (for feed expiry). Returns every position with its view; `eligible` ones are
     * BTS-backed with a valid feed, so they can take BTS collateral in a plan.
     */
    function positionsFrom({ callOrders, assets, bitassets, now = Date.now() }) {
        const nowMs = now instanceof Date ? now.getTime() : Number(now);
        return (callOrders || []).map((o) => {
            const debtId = o.call_price && o.call_price.quote && o.call_price.quote.asset_id;
            const asset = assets[debtId] || null;
            const bitasset = asset && bitassets[asset.bitasset_data_id] || null;
            const collateralId = (o.call_price && o.call_price.base && o.call_price.base.asset_id)
                || (bitasset && bitasset.options && bitasset.options.short_backing_asset);
            const p = {
                id: o.id,
                debtId,
                symbol: asset ? asset.symbol : debtId,
                precision: asset ? asset.precision : 0,
                collateralId,
                collateral: big(o.collateral),
                debt: big(o.debt),
                tcr: o.target_collateral_ratio === undefined || o.target_collateral_ratio === null ? null : Number(o.target_collateral_ratio),
                feed: null,
                btsBacked: collateralId === BTS,
                eligible: false,
                pending: false,             // BTS-backed, but its feed wasn't read (the caller reads only what it shows)
                note: null,
                feedExpired: false
            };
            if (collateralId !== BTS) { p.note = "Backed by another asset, not BTS"; return p; }
            if (p.debt <= 0n) { p.note = "No debt"; return p; }
            if (!asset || !bitasset) { p.note = "Price data not loaded"; p.pending = true; return p; }
            const feed = feedOf(bitasset, debtId);
            if (!feed) { p.note = "No valid price feed"; return p; }
            p.feed = feed;
            const lifetime = Number((bitasset.options || {}).feed_lifetime_sec || 0) * 1000;
            const published = parseChainTime(bitasset.current_feed_publication_time);
            p.feedExpired = !!(lifetime && Number.isFinite(published) && nowMs - published > lifetime);
            p.published = bitasset.current_feed_publication_time || null;
            p.eligible = true;
            Object.assign(p, viewOf(p, 0n));
            p.tcrView = tcrView(p.tcr, p.feed, p.cr);
            return p;
        });
    }

    // ---------- target collateral ratio ----------
    // Share of the debt (0..1) a margin call buys back once CR has fallen to `cr`, at the worst price
    // (MSSR x feed). tcrMilli: the position's TCR in permille, or null (none: the whole debt).
    function callShare(tcrMilli, feed, cr) {
        if (tcrMilli === null || tcrMilli === undefined) return 1;
        const t = Math.max(tcrMilli, feed.mcrMilli) / 1000;
        if (t <= feed.mssr) return 1; // the chain buys back the whole debt here too
        return Math.min(1, Math.max(0, (t - cr) / (t - feed.mssr)));
    }

    /*
     * What a TCR does for a position at collateral ratio `cr`: status "none" (a call closes the whole
     * position), "mcr" (at or under MCR, which the chain treats as MCR: a call buys back only the
     * shortfall) or "high" (above MCR: a call buys back a larger slice at once). sells: the share of the
     * debt bought back if the feed ends CALL_OVERSHOOT past the call line, or at `cr` when the position
     * is already further under it (now: true), as one waiting for a matching order is.
     */
    function tcrView(tcrMilli, feed, cr = Infinity) {
        const none = tcrMilli === null || tcrMilli === undefined;
        const mark = feed.mcr / CALL_OVERSHOOT;
        return {
            tcr: none ? null : tcrMilli,
            status: none ? "none" : tcrMilli <= feed.mcrMilli ? "mcr" : "high",
            sells: callShare(none ? null : tcrMilli, feed, Math.min(cr, mark)),
            now: cr < mark
        };
    }

    // A position whose TCR "set to MCR" would change: none, or above MCR
    const tcrNeedsReset = (p) => p.tcr === null || p.tcr > p.feed.mcrMilli;

    // The "up to CR" default: TARGET_OVER_MCR x the highest MCR among the positions, to 2 decimals, or null
    function defaultTargetCr(positions) {
        const mcrs = (positions || []).filter((p) => p.eligible).map((p) => p.feed.mcr);
        return mcrs.length ? Math.round(Math.max(...mcrs) * TARGET_OVER_MCR * 100) / 100 : null;
    }

    // Ratios of position p with `add` extra BTS collateral
    function viewOf(p, add) {
        const c = Number(p.collateral + add), d = Number(p.debt);
        const level = c / (d * ratio(p.feed.line));
        const cr = c / (d * ratio(p.feed.settle));
        const feedPx = toNum(p.feed.settle.debt, p.precision) / toNum(p.feed.settle.bts, BTS_PRECISION); // debt asset per BTS
        return {
            level,
            cr,
            headroomPct: (1 - 1 / level) * 100,
            feedPrice: feedPx,
            callPrice: feedPx / level   // debt asset per BTS at which the position is margin-called
        };
    }

    // BTS units of collateral that put p at `level`, as a Number
    const collateralAtLevel = (p, level) => level * Number(p.debt) * ratio(p.feed.line);

    // ---------- plans ----------
    const byLevel = (a, b) => a.level - b.level || (a.id < b.id ? -1 : 1);

    // Water-filling: one common level L for the weakest positions; sum of adds == budget
    function evenAdds(list, budget) {
        const sorted = list.slice().sort(byLevel);
        let sumC = 0, sumW = 0, k = 0, L = 0;
        const B = Number(budget);
        for (k = 0; k < sorted.length; k++) {
            sumC += Number(sorted[k].collateral);
            sumW += Number(sorted[k].debt) * ratio(sorted[k].feed.line);
            L = (B + sumC) / sumW;
            if (k + 1 === sorted.length || L <= sorted[k + 1].level) break;
        }
        const adds = new Map();
        let total = 0n;
        sorted.slice(0, k + 1).forEach((p) => {
            const x = Math.floor(collateralAtLevel(p, L) - Number(p.collateral));
            const add = x > 0 ? BigInt(x) : 0n;
            adds.set(p.id, add);
            total += add;
        });
        // Float rounding: trim any excess from the largest add, give the few spare units to the weakest
        if (total > budget) {
            const top = [...adds.entries()].sort((a, b) => (b[1] > a[1] ? 1 : -1))[0];
            adds.set(top[0], top[1] - (total - budget));
        } else if (total < budget && sorted.length) {
            adds.set(sorted[0].id, (adds.get(sorted[0].id) || 0n) + (budget - total));
        }
        return { adds, level: L };
    }

    /*
     * positions: eligible positions to include. budget: BigInt BTS units (0 is fine when only TCRs change).
     * options:
     *   mode      "even" | "target"
     *   targetCr  Number, e.g. 2.0, for "target"
     *   setTcr    "keep" (each op carries the TCR forward) | "mcr" (set it to the MCR wherever it is
     *             missing or above MCR). An op must move collateral or debt, so a position whose TCR
     *             changes but gets nothing from the budget gets MIN_TOPUP on top of it (tcrOnly).
     * Returns { mode, setTcr, rows, spent (every add), tcrOnly (the BTS of TCR-only adds), unspent (of the
     * budget), tcrChanges, level, warnings }.
     */
    function plan(positions, budget, { mode = "even", targetCr = 2, setTcr = "keep" } = {}) {
        const list = (positions || []).filter((p) => p.eligible);
        const out = { mode, setTcr, rows: [], spent: 0n, tcrOnly: 0n, unspent: budget, tcrChanges: 0, level: null, warnings: [] };
        const adds = list.length && budget > 0n ? budgetAdds(list, budget, mode, targetCr, out) : new Map();

        out.rows = list.slice().sort(byLevel).map((p) => {
            const tcr = setTcr === "mcr" && tcrNeedsReset(p) ? p.feed.mcrMilli : p.tcr;
            const add = adds.get(p.id) || 0n;
            const tcrOnly = tcr !== p.tcr && add === 0n;
            return rowFor(p, tcrOnly ? MIN_TOPUP : add, tcr, tcrOnly);
        });
        out.spent = out.rows.reduce((s, r) => s + r.add, 0n);
        out.tcrOnly = out.rows.reduce((s, r) => s + (r.tcrOnly ? r.add : 0n), 0n);
        out.unspent = budget - (out.spent - out.tcrOnly);
        out.tcrChanges = out.rows.filter((r) => r.tcrChanged).length;
        const weak = out.rows.filter((r) => r.add > 0n && r.after.level < WARN_LEVEL).map((r) => r.position.symbol);
        if (weak.length) {
            out.warnings.push(`${weak.join(", ")} would still be under, or within 5% of, the margin-call line after this top-up. ` +
                "The chain accepts it, but the position can still be margin-called against the order book.");
        }
        const expired = out.rows.filter((r) => r.add > 0n && r.position.feedExpired).map((r) => r.position.symbol);
        if (expired.length) out.warnings.push(`${expired.join(", ")}: the price feed has expired, so ratios use the last published feed.`);
        return out;
    }

    // The budget's adds by position id (all under MIN_TOPUP dropped); sets out.level and target warnings
    function budgetAdds(list, budget, mode, targetCr, out) {
        let adds;
        if (mode === "target") {
            const tm = BigInt(Math.round(Number(targetCr) * 1000));
            adds = new Map();
            let left = budget;
            for (const p of list.slice().sort(byLevel)) {
                // collateral for targetCr at the feed: ceil(tm * debt * bts / (1000 * debt units))
                const den = 1000n * p.feed.settle.debt;
                const want = (tm * p.debt * p.feed.settle.bts + den - 1n) / den;
                let add = want - p.collateral;
                if (add <= 0n || left <= 0n) { adds.set(p.id, 0n); continue; }
                if (add > left) add = left;
                adds.set(p.id, add);
                left -= add;
            }
            const underMcr = list.filter((p) => Number(targetCr) <= p.feed.mcr).map((p) => p.symbol);
            if (underMcr.length) out.warnings.push(`A ${Number(targetCr).toFixed(2)}x target is at or under the maintenance ratio of ${[...new Set(underMcr)].join(", ")}.`);
        } else {
            // An add under MIN_TOPUP costs more in fees than it protects: re-run without that position
            // (it sits within 1 BTS of the common level anyway), so its share goes to the others
            let pool = list.slice();
            for (;;) {
                const r = evenAdds(pool, budget);
                const small = [...r.adds.entries()].filter(([, a]) => a > 0n && a < MIN_TOPUP)
                    .sort((a, b) => (a[1] < b[1] ? -1 : 1));
                if (!small.length || pool.length === 1) { adds = r.adds; out.level = r.level; break; }
                pool = pool.filter((p) => p.id !== small[0][0]);
            }
        }
        // Dust left over (a target plan's last partial fill, or a budget under 1 BTS) stays in the wallet
        for (const [id, a] of adds) if (a > 0n && a < MIN_TOPUP) adds.set(id, 0n);
        return adds;
    }

    // tcr: the TCR the op sets (permille or null); tcrOnly: the add is there only to carry a TCR change
    function rowFor(p, add, tcr = p.tcr, tcrOnly = false) {
        return {
            position: p, add, tcr, tcrOnly,
            tcrChanged: tcr !== p.tcr,
            before: viewOf(p, 0n), after: viewOf(p, add),
            tcrAfter: tcrView(tcr, p.feed, viewOf(p, add).cr)
        };
    }

    // ---------- budget ----------
    // BTS that can be committed: liquid balance less the fee reserve (which covers op fees as well)
    function spendable(liquidBts, opFee = 0n, ops = 0) {
        const reserve = BTS_FEE_RESERVE > opFee * BigInt(ops) ? BTS_FEE_RESERVE : opFee * BigInt(ops);
        const s = big(liquidBts) - reserve;
        return s > 0n ? s : 0n;
    }

    // Op 3's flat fee from get_global_properties, in BTS units, or null
    function callOrderFee(globalProps) {
        try {
            const fees = globalProps.parameters.current_fees;
            const entry = fees.parameters.find(([code]) => code === 3);
            const scale = BigInt(fees.scale || 10000);
            return (big(entry[1].fee) * scale) / 10000n;
        } catch (_) {
            return null;
        }
    }

    // ---------- operations ----------
    // Fees are placeholders; BeetVault sets them before signing. tcr: the TCR to leave on the position
    // (permille, or null for none); the op replaces the old one either way.
    function callOrderUpdateOp(account, p, add, tcr = p.tcr) {
        return [3, {
            fee: { amount: "0", asset_id: BTS },
            funding_account: account,
            delta_collateral: { amount: add.toString(), asset_id: BTS },
            delta_debt: { amount: "0", asset_id: p.debtId },
            extensions: tcr === null || tcr === undefined ? {} : { target_collateral_ratio: tcr }
        }];
    }

    // One op per position that gains collateral, weakest first, each with the TCR its row sets
    function buildOps(account, result) {
        if (!/^1\.2\.\d+$/.test(String(account || ""))) throw new Error("A 1.2.x account id is needed");
        return result.rows.filter((r) => r.add > 0n).map((r) => callOrderUpdateOp(account, r.position, r.add, r.tcr));
    }

    // Debt asset ids of call orders, and the next page start for get_call_orders_by_account
    const debtIdsOf = (orders) => [...new Set((orders || []).map((o) => o.call_price && o.call_price.quote && o.call_price.quote.asset_id).filter(Boolean))];

    // ---------- what to read ----------
    // Liquid BTS from get_account_balances (its 1.3.0 entry), as BigInt units. Not the statistics
    // object's core_in_balance: the chain copies the balance there only at maintenance (hourly), so
    // it can be far off within the hour.
    function liquidFrom(balances) {
        const row = (balances || []).find((b) => b && b.asset_id === BTS);
        return row ? big(row.amount) : 0n;
    }

    // Bitasset data ids worth reading: only BTS-backed positions at or above the collateral threshold are
    // priced, so the feeds of smaller ones (whose objects carry every publisher's feed) are never fetched
    function bitassetIdsFor(callOrders, assets, minCollateral = DEFAULT_MIN_COLLATERAL) {
        const ids = new Set();
        (callOrders || []).forEach((o) => {
            if (!o.call_price || o.call_price.base.asset_id !== BTS || big(o.collateral) < minCollateral) return;
            const asset = assets[o.call_price.quote.asset_id];
            if (asset && asset.bitasset_data_id) ids.add(asset.bitasset_data_id);
        });
        return [...ids];
    }

    return {
        BTS, BTS_PRECISION, UNIT, DEFAULT_MIN_COLLATERAL, BTS_FEE_RESERVE, MIN_TOPUP, WARN_LEVEL,
        CALL_OVERSHOOT, TARGET_OVER_MCR,
        formatUnits, parseAmount, btsPerDebt, feedOf, positionsFrom, viewOf, plan, spendable,
        callShare, tcrView, tcrNeedsReset, defaultTargetCr,
        callOrderFee, callOrderUpdateOp, buildOps, debtIdsOf, liquidFrom, bitassetIdsFor
    };
});
