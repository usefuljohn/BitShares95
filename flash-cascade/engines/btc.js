/*
 * BTC engine: borrows BTWTY.BTC from credit offer 1.21.689 and sells it for BTS in pool 1.19.539
 * (BTS / BTWTY.BTC), in one transaction. In effect a short of BTC against BTS.
 *
 * Collateral is BTS, the only asset the offer accepts:
 *   liquid:  72 CreditBorrow · 63 BTC→BTS
 *   flash:   67 FlashBorrow · 72 · 63 · 68 FlashRepay   (the wallet covers only the gap)
 *
 * The sale carries `slippageBps` as its tolerance (min_to_receive). simulate(market, input) is pure.
 * Browser: window.BtcEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.BtcEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { ID, POOL, OFFER, big, ceilDiv, amt, reserves, poolSwapOutput, applyPoolSwap, op, FEE_RATE_DENOM } = FC;
    const PM = FC.PoolMath;
    const BTS = ID.BTS, BTC = ID.BTC;
    const BTC_PREC = 8;

    const BTS_FEE_RESERVE = 100n * 100000n; // 100 BTS kept for network fees
    const DEFAULT_SLIPPAGE_BPS = 100n;      // 1.0% on the sale
    const LOSS_WARN_BPS = 300n;             // warn when the sale loses more than 3% of spot value
    const BPS = 10000n;

    const OBJECTS = [OFFER.BTC, POOL.BTS_BTC, ...FC.FLASH_FUNDS.map((f) => f.id)];

    const marketFrom = (o) => ({ offer: o[OFFER.BTC], pool: o[POOL.BTS_BTC], funds: FC.flashFundsFrom(o) });

    const minOf = (x, slip) => (x * (BPS - slip)) / BPS;

    // BTS per BTC at `pool`'s price
    function spotOf(pool) {
        const [rc, rb] = reserves(pool, BTC);
        return rc > 0n ? (Number(rb) / 1e5) / (Number(rc) / 10 ** BTC_PREC) : 0;
    }

    // Loss selling `amount` BTWTY.BTC into `pool`, in basis points of its spot value: impact plus fees.
    function lossBps(pool, amount) {
        const [rc, rb] = reserves(pool, BTC);
        if (amount <= 0n || rc <= 0n || rb <= 0n) return 0n;
        return BPS - (poolSwapOutput(pool, amount, BTC) * BPS * rc) / (amount * rb);
    }

    /*
     * input: { account, balances, borrowAmount (BTWTY.BTC units), funding: "auto" | "liquid" | "flash",
     *          slippageBps, preferredFundId, allowInactive, now (Date) }
     * Returns { isFeasible, isDryRun, funding, badge, ops, summary, warning, error, remedy, metrics, position }.
     */
    function simulate(m, input) {
        const out = { badge: "BTC Short", isFeasible: false, isDryRun: false, funding: null, ops: null, summary: "", warning: null, error: null, remedy: null, metrics: null, position: null };
        const fail = (error, remedy = null, extra = {}) => Object.assign(out, { isFeasible: false, ops: null, error, remedy }, extra);

        const { offer, pool, funds } = m;
        if (!offer) return fail(`Credit offer ${OFFER.BTC} not found on chain.`);
        if (!pool) return fail(`Pool ${POOL.BTS_BTC} not found on chain.`);

        const why = FC.offerInactiveReason(offer, input.now || null);
        if (why && !input.allowInactive) return fail(`Offer ${offer.id} is ${why}.`, "Turn on the dry run to see the operations anyway.");
        out.isDryRun = !!why;

        const bal = (id) => big((input.balances || {})[id]);
        const slip = input.slippageBps != null ? big(input.slippageBps) : DEFAULT_SLIPPAGE_BPS;
        const borrow = big(input.borrowAmount);
        const minDeal = big(offer.min_deal_amount), available = big(offer.current_balance);

        if (borrow <= 0n) return fail("Enter an amount of BTWTY.BTC to borrow.");
        if (borrow < minDeal) return fail(`${amt(borrow, BTC)} is below the offer's minimum deal of ${amt(minDeal, BTC)}.`, `Borrow at least ${amt(minDeal, BTC)}.`);
        if (borrow > available && !out.isDryRun) return fail(`${amt(borrow, BTC)} is more than the offer's ${amt(available, BTC)} available.`, `Borrow ${amt(available, BTC)} or less.`);

        const pledge = FC.collateralFor(offer, BTS, borrow);
        if (pledge <= 0n) return fail(`Offer ${offer.id} doesn't accept BTS as collateral.`);

        const expectedBts = poolSwapOutput(pool, borrow, BTC);
        if (expectedBts <= 0n) return fail(`Pool ${POOL.BTS_BTC} can't take this sale.`);
        const minBts = minOf(expectedBts, slip);
        const loss = lossBps(pool, borrow);
        if (loss > LOSS_WARN_BPS) out.warning = `Selling ${amt(borrow, BTC)} loses ${(Number(loss) / 100).toFixed(2)}% of its value on pool ${POOL.BTS_BTC} (fees and price impact).`;

        // ---- funding: wallet BTS up front, or a flash loan the sale partly repays ----
        const btsHeld = bal(BTS);
        const liquidOk = btsHeld >= pledge + BTS_FEE_RESERVE;
        const funding = input.funding === "liquid" || input.funding === "flash" ? input.funding : (liquidOk ? "liquid" : "flash");
        out.funding = funding;
        const metrics = { borrow, pledge, expectedBts, minBts, loss, btsHeld };

        const borrowOp = op.creditBorrow(input.account, offer, borrow, pledge, BTS);
        const sale = op.poolSwap(input.account, POOL.BTS_BTC, borrow, BTC, minBts, BTS);

        let fund = null, flashFee = 0n, walletNeeded;
        if (funding === "liquid") {
            walletNeeded = pledge + BTS_FEE_RESERVE;
            if (btsHeld < walletNeeded) {
                return fail(`Liquid BTS needs ${amt(walletNeeded, BTS)} (collateral + 100 BTS for fees); the wallet holds ${amt(btsHeld, BTS)}.`,
                    "Switch to Flash BTS: the wallet then only covers what the sale doesn't repay.", { metrics: Object.assign(metrics, { walletNeeded }) });
            }
            out.ops = [borrowOp, sale];
        } else {
            fund = (input.preferredFundId && funds.find((f) => f.id === input.preferredFundId && big(f.cap) >= pledge)) || FC.selectFlashFund(funds, pledge);
            if (!fund) return fail(`No flash fund can lend ${amt(pledge, BTS)}.`, "Borrow less BTWTY.BTC.", { metrics });
            flashFee = FC.flashFeeFor(pledge, fund.fee_rate);
            const gap = pledge + flashFee - minBts;
            walletNeeded = (gap > 0n ? gap : 0n) + BTS_FEE_RESERVE;
            if (btsHeld < walletNeeded) {
                return fail(`Flash BTS needs ${amt(walletNeeded, BTS)} in the wallet (the repayment the sale's guaranteed ${amt(minBts, BTS)} doesn't cover, + 100 BTS for fees); it holds ${amt(btsHeld, BTS)}.`,
                    `Deposit ${amt(walletNeeded - btsHeld, BTS)} or borrow less BTWTY.BTC.`, { metrics: Object.assign(metrics, { walletNeeded, flashFee, fundId: fund.id }) });
            }
            out.ops = [op.flashBorrow(input.account, fund.id, pledge), borrowOp, sale, op.flashRepay(input.account, fund.id, pledge, flashFee)];
        }

        // ---- the short position this leaves ----
        const finalPool = Object.assign({}, pool);
        applyPoolSwap(finalPool, borrow, BTC);
        const creditFee = ceilDiv(borrow * big(offer.fee_rate), FEE_RATE_DENOM);
        const owed = borrow + creditFee;
        const owedBtc = Number(owed) / 10 ** BTC_PREC;
        const buyBack = PM.inputForOutput((x) => poolSwapOutput(finalPool, x, BTS), owed);
        const netCost = pledge + flashFee - expectedBts;
        const now = input.now || new Date();
        out.position = {
            debt: borrow, creditFee, owed,
            due: new Date(now.getTime() + Number(offer.max_duration_seconds) * 1000),
            days: Number(offer.max_duration_seconds) / 86400,
            collateralValue: pledge,
            buyBack,
            closeNow: buyBack === null ? null : expectedBts - buyBack,
            maxLoss: pledge + flashFee - expectedBts,
            breakEven: (Number(expectedBts) / 1e5) / owedBtc,
            walkAway: (Number(pledge) / 1e5) / owedBtc,
            spot: spotOf(pool)
        };
        out.metrics = Object.assign(metrics, { walletNeeded, flashFee, netCost, fundId: fund && fund.id, fundLabel: fund && fund.label });
        out.isFeasible = true;
        out.badge = `${out.isDryRun ? "DRY RUN · " : ""}BTS · ${funding === "flash" ? "Flash" : "Liquid"} · ${amt(borrow, BTC)}`;

        const steps = [];
        if (fund) steps.push(`Flash-borrow <strong>${amt(pledge, BTS)}</strong> from fund <code>${fund.id}</code> (${fund.label}).`);
        steps.push(`Pledge <strong>${amt(pledge, BTS)}</strong> to borrow <strong>${amt(borrow, BTC)}</strong> from offer <code>${offer.id}</code> for ${out.position.days} days.`);
        steps.push(`Sell it for <strong>~${amt(expectedBts, BTS)}</strong> in pool <code>${POOL.BTS_BTC}</code> (min ${amt(minBts, BTS)}).`);
        if (fund) steps.push(`Repay the flash loan: <strong>${amt(pledge + flashFee, BTS)}</strong> (fee ${amt(flashFee, BTS)}).`);
        out.summary = `<h3>BTC Short</h3><p>${steps.map((s, i) => `${i + 1}. ${s}`).join("<br>")}</p>` +
            `<p><strong>Net BTS cost: ${netCost >= 0n ? amt(netCost, BTS) : `+${amt(-netCost, BTS)} received`}</strong>, held as collateral until the deal is repaid or expires.</p>`;
        return out;
    }

    return { OBJECTS, BTS_FEE_RESERVE, DEFAULT_SLIPPAGE_BPS, LOSS_WARN_BPS, marketFrom, spotOf, lossBps, simulate };
});
