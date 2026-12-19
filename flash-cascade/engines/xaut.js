/*
 * XAUT engine: borrows XBTSX.XAUT from credit offer 1.21.672 against BTS, sells it for XBTSX.USDT in
 * pool 1.19.473 and the USDT for BTS in pool 1.19.48. In effect a short of gold against BTS whose
 * worst case is capped: an unpaid deal costs the collateral, and the swaps have already paid out.
 *
 *   liquid:  72 CreditBorrow · 63 XAUT→USDT · 63 USDT→BTS            (wallet holds the collateral)
 *   flash:   67 FlashBorrow · 72 · 63 · 63 · 68 FlashRepay            (wallet covers only the gap)
 *
 * The flash gap is sized from the swaps' guaranteed minimums, not their expected outputs, because the
 * flash repayment is a fixed amount. Hop 2 sells hop 1's guaranteed USDT unless held USDT can cushion
 * hop 1's slippage (the Cascade tab's rule for USDC -> USDT -> BTS).
 *
 * simulate(market, input) is pure. Browser: window.XautEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.XautEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { ID, POOL, OFFER, big, ceilDiv, amt, reserves, poolSwapOutput, applyPoolSwap, op, FEE_RATE_DENOM } = FC;
    const BTS = ID.BTS, USDT = ID.USDT, XAUT = ID.XAUT;

    const BTS_FEE_RESERVE = 100n * 100000n; // 100 BTS kept for network fees
    const DEFAULT_SLIPPAGE_BPS = 100n;      // 1.0% per hop
    const DEFAULT_IMPACT_LIMIT_BPS = 500n;  // warn above 5.00% loss on pool 1.19.473
    const BPS = 10000n;

    const OBJECTS = [OFFER.XAUT, POOL.USDT_XAUT, POOL.BTS_USDT, ...FC.FLASH_FUNDS.map((f) => f.id)];

    const marketFrom = (o) => ({
        offer: o[OFFER.XAUT],
        xautPool: o[POOL.USDT_XAUT],
        usdtPool: o[POOL.BTS_USDT],
        funds: FC.flashFundsFrom(o)
    });

    const clone = (pool) => Object.assign({}, pool);

    /*
     * Loss on pool 1.19.473 selling `borrow` XAUT, in basis points of its spot value: price impact plus
     * the pool's taker fee and the market fees. 0n for an empty pool or no amount.
     */
    function impactBps(pool, borrow) {
        const [resXaut, resUsdt] = reserves(pool, XAUT);
        if (borrow <= 0n || resXaut <= 0n || resUsdt <= 0n) return 0n;
        const out = poolSwapOutput(pool, borrow, XAUT);
        return BPS - (out * BPS * resXaut) / (borrow * resUsdt);
    }

    // The two swaps for `borrow` XAUT: expected and guaranteed amounts, and the hop 2 sale.
    function route(m, borrow, usdtHeld, slippageBps) {
        const expectedUsdt = poolSwapOutput(m.xautPool, borrow, XAUT);
        const minUsdt = (expectedUsdt * (BPS - slippageBps)) / BPS;
        const cushioned = usdtHeld >= expectedUsdt - minUsdt;
        const hop2 = cushioned ? expectedUsdt : minUsdt;
        const expectedBts = poolSwapOutput(m.usdtPool, hop2, USDT);
        const minBts = (expectedBts * (BPS - slippageBps)) / BPS;
        return { expectedUsdt, minUsdt, cushioned, hop2, expectedBts, minBts };
    }

    // BTS it would take to buy `xaut` back through 1.19.48 -> 1.19.473, on pools after this trade's swaps.
    function buyBackBts(m, borrow, r, xaut) {
        const xp = clone(m.xautPool), up = clone(m.usdtPool);
        applyPoolSwap(xp, borrow, XAUT);
        applyPoolSwap(up, r.hop2, USDT);
        const usdt = FC.PoolMath.inputForOutput((x) => poolSwapOutput(xp, x, USDT), xaut);
        if (usdt === null) return null;
        return FC.PoolMath.inputForOutput((x) => poolSwapOutput(up, x, BTS), usdt);
    }

    /*
     * Largest borrow whose loss on pool 1.19.473 stays within `limitBps`, between the offer's minimum
     * deal and its balance; null when even the minimum exceeds it or the offer is empty.
     */
    function maxBorrowForImpact(m, limitBps = DEFAULT_IMPACT_LIMIT_BPS) {
        if (!m.offer || !m.xautPool) return null;
        let lo = big(m.offer.min_deal_amount), hi = big(m.offer.current_balance);
        if (lo <= 0n) lo = 1n;
        if (hi < lo || impactBps(m.xautPool, lo) > limitBps) return null;
        if (impactBps(m.xautPool, hi) <= limitBps) return hi;
        while (hi - lo > 1n) {
            const mid = (lo + hi) / 2n;
            if (impactBps(m.xautPool, mid) <= limitBps) lo = mid; else hi = mid;
        }
        return lo;
    }

    /*
     * input: { account, balances, borrowAmount (XAUT units), mode: "auto" | "liquid" | "flash",
     *          slippageBps, impactLimitBps, preferredFundId, allowInactive, now (Date) }
     * Returns { isFeasible, isDryRun, mode, badge, ops, summary, warning, error, remedy, metrics, position }.
     */
    function simulate(m, input) {
        const out = { badge: "XAUT Short", isFeasible: false, isDryRun: false, mode: null, ops: null, summary: "", warning: null, error: null, remedy: null, metrics: null, position: null };
        const fail = (error, remedy = null) => Object.assign(out, { isFeasible: false, ops: null, error, remedy });

        const { offer, xautPool, usdtPool, funds } = m;
        if (!offer) return fail(`Credit offer ${OFFER.XAUT} not found on chain.`);
        if (!xautPool || !usdtPool) return fail(`Pool ${!xautPool ? POOL.USDT_XAUT : POOL.BTS_USDT} not found on chain.`);

        const why = FC.offerInactiveReason(offer, input.now || null);
        if (why && !input.allowInactive) return fail(`Offer ${offer.id} is ${why}.`, "Turn on the dry run to see the operations anyway.");
        out.isDryRun = !!why;

        const bal = (id) => big((input.balances || {})[id]);
        const slippageBps = input.slippageBps != null ? big(input.slippageBps) : DEFAULT_SLIPPAGE_BPS;
        const limitBps = input.impactLimitBps != null ? big(input.impactLimitBps) : DEFAULT_IMPACT_LIMIT_BPS;
        const borrow = big(input.borrowAmount);
        const minDeal = big(offer.min_deal_amount), available = big(offer.current_balance);

        if (borrow <= 0n) return fail("Enter an amount of XAUT to borrow.");
        if (borrow < minDeal) return fail(`${amt(borrow, XAUT)} is below the offer's minimum deal of ${amt(minDeal, XAUT)}.`, `Borrow at least ${amt(minDeal, XAUT)}.`);
        if (borrow > available && !out.isDryRun) return fail(`${amt(borrow, XAUT)} is more than the offer's ${amt(available, XAUT)} available.`, `Borrow ${amt(available, XAUT)} or less.`);

        const collateral = FC.collateralFor(offer, BTS, borrow);
        if (collateral <= 0n) return fail(`Offer ${offer.id} doesn't accept BTS collateral.`);

        const r = route(m, borrow, bal(USDT), slippageBps);
        if (r.expectedUsdt <= 0n || r.expectedBts <= 0n) return fail(`Pool ${r.expectedUsdt <= 0n ? POOL.USDT_XAUT : POOL.BTS_USDT} can't take this swap.`);

        const impact = impactBps(xautPool, borrow);
        if (impact > limitBps) {
            out.warning = `Selling ${amt(borrow, XAUT)} loses ${(Number(impact) / 100).toFixed(2)}% on pool ${POOL.USDT_XAUT} (limit ${(Number(limitBps) / 100).toFixed(2)}%). The pool holds only ${amt(reserves(xautPool, XAUT)[0], XAUT)}; a smaller borrow keeps more of its value.`;
        }

        // Liquid needs the whole collateral up front; flash needs only what the swaps don't repay
        const btsHeld = bal(BTS);
        const liquidOk = btsHeld >= collateral + BTS_FEE_RESERVE;
        const mode = input.mode === "liquid" || input.mode === "flash" ? input.mode : (liquidOk ? "liquid" : "flash");
        out.mode = mode;

        const swaps = [
            op.poolSwap(input.account, POOL.USDT_XAUT, borrow, XAUT, r.minUsdt, USDT),
            op.poolSwap(input.account, POOL.BTS_USDT, r.hop2, USDT, r.minBts, BTS)
        ];
        const borrowOp = op.creditBorrow(input.account, offer, borrow, collateral, BTS);

        let fund = null, flashFee = 0n, walletNeeded;
        if (mode === "liquid") {
            walletNeeded = collateral + BTS_FEE_RESERVE;
            if (!liquidOk) {
                return Object.assign(fail(`Liquid BTS needs ${amt(walletNeeded, BTS)} (collateral + 100 BTS for fees); the wallet holds ${amt(btsHeld, BTS)}.`,
                    "Switch to Flash BTS: the wallet then only covers what the swaps don't repay."), { mode, metrics: { borrow, collateral, walletNeeded, btsHeld, impact, ...r } });
            }
            out.ops = [borrowOp, ...swaps];
        } else {
            fund = (input.preferredFundId && funds.find((f) => f.id === input.preferredFundId && big(f.cap) >= collateral)) || FC.selectFlashFund(funds, collateral);
            if (!fund) return fail(`No flash fund can lend ${amt(collateral, BTS)}.`, "Borrow less XAUT.");
            flashFee = FC.flashFeeFor(collateral, fund.fee_rate);
            const gap = collateral + flashFee - r.minBts;
            walletNeeded = (gap > 0n ? gap : 0n) + BTS_FEE_RESERVE;
            if (btsHeld < walletNeeded) {
                return Object.assign(fail(`Flash BTS needs ${amt(walletNeeded, BTS)} in the wallet (the repayment the swaps' guaranteed ${amt(r.minBts, BTS)} doesn't cover, + 100 BTS for fees); it holds ${amt(btsHeld, BTS)}.`,
                    `Deposit ${amt(walletNeeded - btsHeld, BTS)} or borrow less XAUT.`), { mode, metrics: { borrow, collateral, walletNeeded, btsHeld, impact, fundId: fund.id, ...r } });
            }
            out.ops = [op.flashBorrow(input.account, fund.id, collateral), borrowOp, ...swaps, op.flashRepay(input.account, fund.id, collateral, flashFee)];
        }

        // The short position this leaves: XAUT owed, what closing it costs, and the capped worst case
        const creditFee = ceilDiv(borrow * big(offer.fee_rate), FEE_RATE_DENOM);
        const owed = borrow + creditFee;
        const netLocked = collateral + flashFee - r.expectedBts;
        const buyBack = buyBackBts(m, borrow, r, owed);
        const now = input.now || new Date();
        const days = Number(offer.max_duration_seconds) / 86400;
        const xautUnits = Number(owed) / 10 ** FC.asset(XAUT).precision;
        const [resXaut, resUsdt] = reserves(xautPool, XAUT);
        const [resUsdt48, resBts] = reserves(usdtPool, USDT);
        const spot = (Number(resUsdt) / Number(resXaut)) * (Number(resBts) / 1e5) / (Number(resUsdt48) / 1e6);
        out.position = {
            debt: borrow, creditFee, owed,
            due: new Date(now.getTime() + Number(offer.max_duration_seconds) * 1000),
            days,
            buyBack,                                            // BTS to close right after this trade
            closeNow: buyBack === null ? null : r.expectedBts - buyBack, // + profit / - cost of closing at once
            maxLoss: netLocked,                                 // never repaying: collateral lost, swap proceeds kept
            breakEven: (Number(r.expectedBts) / 1e5) / xautUnits,   // BTS per XAUT at which buying back costs the proceeds
            walkAway: (Number(collateral) / 1e5) / xautUnits,       // above this, repaying costs more than the collateral
            spot                                                 // BTS per XAUT across both pools now
        };
        out.metrics = { borrow, collateral, walletNeeded, btsHeld, impact, netLocked, flashFee, fundId: fund && fund.id, fundLabel: fund && fund.label, ...r };
        out.isFeasible = true;
        out.badge = `${out.isDryRun ? "DRY RUN · " : ""}${mode === "flash" ? "Flash BTS" : "Liquid BTS"} · ${amt(borrow, XAUT)}`;

        const steps = [];
        if (fund) steps.push(`Flash-borrow <strong>${amt(collateral, BTS)}</strong> from fund <code>${fund.id}</code> (${fund.label}).`);
        steps.push(`Pledge <strong>${amt(collateral, BTS)}</strong> to borrow <strong>${amt(borrow, XAUT)}</strong> from offer <code>${offer.id}</code> for ${days} days.`);
        steps.push(`Sell it for <strong>~${amt(r.expectedUsdt, USDT)}</strong> in pool <code>${POOL.USDT_XAUT}</code> (min ${amt(r.minUsdt, USDT)}).`);
        steps.push(`Sell ${amt(r.hop2, USDT)} for <strong>~${amt(r.expectedBts, BTS)}</strong> in pool <code>${POOL.BTS_USDT}</code> (min ${amt(r.minBts, BTS)}).`);
        if (fund) steps.push(`Repay the flash loan: <strong>${amt(collateral + flashFee, BTS)}</strong> (fee ${amt(flashFee, BTS)}).`);
        const note = r.cushioned ? "" : `<br><span class="summary-note">🛡️ Hop 2 sells hop 1's guaranteed ${amt(r.hop2, USDT)}; any extra USDT stays in the wallet.</span>`;
        out.summary = `<h3>XAUT Short</h3><p>${steps.map((s, i) => `${i + 1}. ${s}`).join("<br>")}${note}</p>` +
            `<p><strong>BTS locked: ${amt(netLocked, BTS)}</strong>. That's the collateral${fund ? " plus the flash fee" : ""} less the BTS the swaps return, and it's the most this can lose.</p>`;
        return out;
    }

    return { OBJECTS, BTS_FEE_RESERVE, DEFAULT_SLIPPAGE_BPS, DEFAULT_IMPACT_LIMIT_BPS, marketFrom, impactBps, route, maxBorrowForImpact, simulate };
});
