/*
 * XRP engine: borrows IOB.XRP from credit offer 1.21.670 and sells it for BTS in pool 1.19.133
 * (BTS / IOB.XRP), in one transaction. In effect a short of XRP against BTS.
 *
 * Collateral:
 *   bts  Pledge BTS.
 *          liquid:  72 CreditBorrow · 63 XRP→BTS
 *          flash:   67 FlashBorrow · 72 · 63 · 68 FlashRepay   (the wallet covers only the gap)
 *   lp   Pledge IOB.BTSXRP, the share asset of pool 1.19.133: held shares first, the rest minted in the
 *        same transaction from BTS + IOB.XRP (held IOB.XRP first, the rest bought with BTS in the pool).
 *          [67] · [63 BTS→XRP] · [61 PoolDeposit] · 72 · 63 XRP→BTS · [68]
 *
 * Every step is priced on the pool the step before it leaves (buy → deposit → sale all hit 1.19.133).
 * The ops carry guaranteed amounts only: the deposit offers the bought IOB.XRP at the buy's minimum,
 * and `slippageBps` extra shares and extra BTS, so a pool that moves up to that much before the
 * transaction runs still mints the shares the borrow pledges. What the chain doesn't take (BTS dust,
 * IOB.XRP above the buy's minimum, the extra shares) stays in the wallet.
 *
 * simulate(market, input) is pure. Browser: window.XrpEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.XrpEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { ID, POOL, OFFER, big, bigMin, ceilDiv, amt, reserves, poolSwapOutput, applyPoolSwap, pairedAmount, dynamicId, op, FEE_RATE_DENOM } = FC;
    const PM = FC.PoolMath;
    const BTS = ID.BTS, XRP = ID.IOB_XRP, LP = ID.LP_BTS_XRP;

    const BTS_FEE_RESERVE = 100n * 100000n; // 100 BTS kept for network fees
    const DEFAULT_SLIPPAGE_BPS = 100n;      // 1.0% per swap, and the deposit's tolerance
    const LOSS_WARN_BPS = 300n;             // warn when the sale loses more than 3% of spot value
    const BPS = 10000n;

    const OBJECTS = [OFFER.XRP, POOL.BTS_XRP, dynamicId(LP), ...FC.FLASH_FUNDS.map((f) => f.id)];

    const marketFrom = (o) => ({
        offer: o[OFFER.XRP],
        pool: o[POOL.BTS_XRP],
        lpSupply: big((o[dynamicId(LP)] || {}).current_supply),
        funds: FC.flashFundsFrom(o)
    });

    const clone = (pool) => Object.assign({}, pool);
    const minOf = (x, slip) => (x * (BPS - slip)) / BPS;
    const plus = (x, slip) => ceilDiv(x * (BPS + slip), BPS);
    const ab = (pool, amounts) => [amounts[pool.asset_a] || 0n, amounts[pool.asset_b] || 0n];

    // BTS per XRP at `pool`'s price
    function spotOf(pool) {
        const [rx, rb] = reserves(pool, XRP);
        return rx > 0n ? (Number(rb) / 1e5) / (Number(rx) / 1e4) : 0;
    }

    // Loss selling `amount` IOB.XRP into `pool`, in basis points of its spot value: impact plus fees.
    function lossBps(pool, amount) {
        const [rx, rb] = reserves(pool, XRP);
        if (amount <= 0n || rx <= 0n || rb <= 0n) return 0n;
        return BPS - (poolSwapOutput(pool, amount, XRP) * BPS * rx) / (amount * rb);
    }

    // BTS value of `shares` IOB.BTSXRP, both sides of the pool at its own price
    function shareValueBts(pool, shares, supply) {
        if (supply <= 0n) return 0n;
        const [rb] = reserves(pool, BTS);
        return (2n * rb * shares) / supply;
    }

    /*
     * Mints at least `need` IOB.BTSXRP: held IOB.XRP first, the rest bought with BTS, deposited with
     * paired BTS. Returns { target, xrpHeldUsed, buy, depBts, depXrp, deposit, poolAfterBuy,
     * poolAfterDeposit, supplyAfter } or { error }.
     */
    function planMint(m, need, xrpHeld, slip) {
        const { pool, lpSupply: supply } = m;
        const target = plus(need, slip);
        const [rx0] = reserves(pool, XRP);
        const xrpWant = ceilDiv(target * rx0, supply) + 1n;
        const xrpHeldUsed = bigMin(xrpHeld, xrpWant);
        const poolAfterBuy = clone(pool);
        let buy = null;
        if (xrpWant > xrpHeldUsed) {
            const want = xrpWant - xrpHeldUsed;
            const btsIn = want < rx0 ? PM.inputForOutput((x) => minOf(poolSwapOutput(pool, x, BTS), slip), want) : null;
            if (btsIn === null) return { error: `Pool ${POOL.BTS_XRP} can't supply ${amt(want, XRP)}.` };
            const expected = applyPoolSwap(poolAfterBuy, btsIn, BTS);
            buy = { btsIn, expected, min: minOf(expected, slip) };
        }
        // Buying moves the price toward IOB.XRP, so the guaranteed amount still covers `target`
        const depXrp = xrpHeldUsed + (buy ? buy.min : 0n);
        const depBts = plus(pairedAmount(poolAfterBuy, depXrp, XRP, true), slip);
        const [amountA, amountB] = ab(poolAfterBuy, { [BTS]: depBts, [XRP]: depXrp });
        const deposit = PM.estimateDeposit(poolAfterBuy, amountA, amountB, supply);
        if (deposit.shares < need) return { error: `The deposit mints only ${amt(deposit.shares, LP)} of the ${amt(need, LP)} needed.` };
        const poolAfterDeposit = clone(poolAfterBuy);
        poolAfterDeposit.balance_a = (big(poolAfterBuy.balance_a) + deposit.takeA).toString();
        poolAfterDeposit.balance_b = (big(poolAfterBuy.balance_b) + deposit.takeB).toString();
        const [takeBts, takeXrp] = poolAfterBuy.asset_a === BTS ? [deposit.takeA, deposit.takeB] : [deposit.takeB, deposit.takeA];
        return { target, xrpHeldUsed, buy, depBts, depXrp, deposit, takeBts, takeXrp, poolAfterBuy, poolAfterDeposit, supplyAfter: supply + deposit.shares };
    }

    /*
     * input: { account, balances, borrowAmount (IOB.XRP units), collateral: "bts" | "lp",
     *          funding: "auto" | "liquid" | "flash", slippageBps, preferredFundId, allowInactive, now (Date) }
     * Returns { isFeasible, isDryRun, collateral, funding, badge, ops, summary, warning, error, remedy,
     *           metrics, position }.
     */
    function simulate(m, input) {
        const out = { badge: "XRP Short", isFeasible: false, isDryRun: false, collateral: null, funding: null, ops: null, summary: "", warning: null, error: null, remedy: null, metrics: null, position: null };
        const fail = (error, remedy = null, extra = {}) => Object.assign(out, { isFeasible: false, ops: null, error, remedy }, extra);

        const { offer, pool, funds, lpSupply } = m;
        if (!offer) return fail(`Credit offer ${OFFER.XRP} not found on chain.`);
        if (!pool) return fail(`Pool ${POOL.BTS_XRP} not found on chain.`);

        const why = FC.offerInactiveReason(offer, input.now || null);
        if (why && !input.allowInactive) return fail(`Offer ${offer.id} is ${why}.`, "Turn on the dry run to see the operations anyway.");
        out.isDryRun = !!why;

        const bal = (id) => big((input.balances || {})[id]);
        const slip = input.slippageBps != null ? big(input.slippageBps) : DEFAULT_SLIPPAGE_BPS;
        const borrow = big(input.borrowAmount);
        const minDeal = big(offer.min_deal_amount), available = big(offer.current_balance);

        if (borrow <= 0n) return fail("Enter an amount of IOB.XRP to borrow.");
        if (borrow < minDeal) return fail(`${amt(borrow, XRP)} is below the offer's minimum deal of ${amt(minDeal, XRP)}.`, `Borrow at least ${amt(minDeal, XRP)}.`);
        if (borrow > available && !out.isDryRun) return fail(`${amt(borrow, XRP)} is more than the offer's ${amt(available, XRP)} available.`, `Borrow ${amt(available, XRP)} or less.`);

        const collateral = input.collateral === "lp" ? "lp" : "bts";
        const colId = collateral === "lp" ? LP : BTS;
        out.collateral = collateral;
        const pledge = FC.collateralFor(offer, colId, borrow);
        if (pledge <= 0n) return fail(`Offer ${offer.id} doesn't accept ${FC.label(colId)} as collateral.`);

        // ---- collateral: BTS, or held + minted IOB.BTSXRP; `outlay` is the BTS spent before the sale ----
        let mint = null, heldShares = 0n, outlay;
        if (collateral === "bts") {
            outlay = pledge;
        } else {
            heldShares = bigMin(bal(LP), pledge);
            const need = pledge - heldShares;
            outlay = 0n;
            if (need > 0n) {
                if (lpSupply <= 0n) return fail(`IOB.BTSXRP supply couldn't be read, so the deposit can't be sized.`);
                mint = planMint(m, need, bal(XRP), slip);
                if (mint.error) return fail(mint.error, "Borrow less IOB.XRP.");
                outlay = (mint.buy ? mint.buy.btsIn : 0n) + mint.depBts;
            }
        }

        const salePool = mint ? mint.poolAfterDeposit : pool;
        const expectedBts = poolSwapOutput(salePool, borrow, XRP);
        if (expectedBts <= 0n) return fail(`Pool ${POOL.BTS_XRP} can't take this sale.`);
        const minBts = minOf(expectedBts, slip);
        const loss = lossBps(salePool, borrow);
        if (loss > LOSS_WARN_BPS) out.warning = `Selling ${amt(borrow, XRP)} loses ${(Number(loss) / 100).toFixed(2)}% of its value on pool ${POOL.BTS_XRP} (fees and price impact).`;

        // ---- funding: wallet BTS up front, or a flash loan the sale repays ----
        const btsHeld = bal(BTS);
        const liquidOk = btsHeld >= outlay + BTS_FEE_RESERVE;
        const funding = outlay === 0n ? "liquid" : input.funding === "liquid" || input.funding === "flash" ? input.funding : (liquidOk ? "liquid" : "flash");
        out.funding = funding;
        const metrics = { borrow, pledge, colId, heldShares, mint, outlay, expectedBts, minBts, loss, btsHeld };

        const pre = [];
        if (mint && mint.buy) pre.push(op.poolSwap(input.account, POOL.BTS_XRP, mint.buy.btsIn, BTS, mint.buy.min, XRP));
        if (mint) pre.push(op.poolDeposit(input.account, pool, { [BTS]: mint.depBts, [XRP]: mint.depXrp }));
        const borrowOp = op.creditBorrow(input.account, offer, borrow, pledge, colId);
        const sale = op.poolSwap(input.account, POOL.BTS_XRP, borrow, XRP, minBts, BTS);

        let fund = null, flashFee = 0n, walletNeeded;
        if (funding === "liquid") {
            walletNeeded = outlay + BTS_FEE_RESERVE;
            if (btsHeld < walletNeeded) {
                return fail(`Liquid BTS needs ${amt(walletNeeded, BTS)} (${collateral === "bts" ? "collateral" : "the IOB.XRP purchase and deposit"} + 100 BTS for fees); the wallet holds ${amt(btsHeld, BTS)}.`,
                    "Switch to Flash BTS: the wallet then only covers what the sale doesn't repay.", { metrics: Object.assign(metrics, { walletNeeded }) });
            }
            out.ops = [...pre, borrowOp, sale];
        } else {
            fund = (input.preferredFundId && funds.find((f) => f.id === input.preferredFundId && big(f.cap) >= outlay)) || FC.selectFlashFund(funds, outlay);
            if (!fund) return fail(`No flash fund can lend ${amt(outlay, BTS)}.`, "Borrow less IOB.XRP.", { metrics });
            flashFee = FC.flashFeeFor(outlay, fund.fee_rate);
            // Sized on the sale's guaranteed minimum; the deposit's unused BTS isn't counted on
            const gap = outlay + flashFee - minBts;
            walletNeeded = (gap > 0n ? gap : 0n) + BTS_FEE_RESERVE;
            if (btsHeld < walletNeeded) {
                return fail(`Flash BTS needs ${amt(walletNeeded, BTS)} in the wallet (the repayment the sale's guaranteed ${amt(minBts, BTS)} doesn't cover, + 100 BTS for fees); it holds ${amt(btsHeld, BTS)}.`,
                    `Deposit ${amt(walletNeeded - btsHeld, BTS)} or borrow less IOB.XRP.`, { metrics: Object.assign(metrics, { walletNeeded, flashFee, fundId: fund.id }) });
            }
            out.ops = [op.flashBorrow(input.account, fund.id, outlay), ...pre, borrowOp, sale, op.flashRepay(input.account, fund.id, outlay, flashFee)];
        }

        // ---- the short position this leaves ----
        const finalPool = clone(salePool);
        applyPoolSwap(finalPool, borrow, XRP);
        const supplyAfter = mint ? mint.supplyAfter : lpSupply;
        const creditFee = ceilDiv(borrow * big(offer.fee_rate), FEE_RATE_DENOM);
        const owed = borrow + creditFee;
        const owedXrp = Number(owed) / 1e4;
        const buyBack = PM.inputForOutput((x) => poolSwapOutput(finalPool, x, BTS), owed);
        const collateralValue = collateral === "bts" ? pledge : shareValueBts(finalPool, pledge, supplyAfter);
        // BTS the trade costs the wallet, expected: what the ops spend, less the sale and what the deposit returns
        const refund = mint ? mint.depBts - mint.takeBts : 0n;
        const netCost = outlay + flashFee - expectedBts - refund;
        let walkAway;
        if (collateral === "bts") {
            walkAway = (Number(pledge) / 1e5) / owedXrp;
        } else {
            // Shares are worth 2·sqrt(k·p)·S/supply BTS at price p; repaying costs owed·p
            const [rb, rx] = reserves(finalPool, BTS);
            const k = Number(rb) * Number(rx);
            const pUnits = (4 * k * Number(pledge) ** 2) / (Number(supplyAfter) ** 2 * Number(owed) ** 2);
            walkAway = pUnits * 1e4 / 1e5;
        }
        const now = input.now || new Date();
        out.position = {
            debt: borrow, creditFee, owed,
            due: new Date(now.getTime() + Number(offer.max_duration_seconds) * 1000),
            days: Number(offer.max_duration_seconds) / 86400,
            collateral, collateralValue,
            buyBack,
            closeNow: buyBack === null ? null : expectedBts - buyBack,
            maxLoss: collateral === "bts" ? pledge + flashFee - expectedBts : null, // LP: the shares' value moves with XRP
            breakEven: (Number(expectedBts) / 1e5) / owedXrp,
            walkAway,
            spot: spotOf(pool)
        };
        const leftover = {
            shares: mint ? mint.deposit.shares - (pledge - heldShares) : 0n,
            xrp: mint && mint.buy ? mint.buy.expected - mint.buy.min : 0n,
            bts: refund
        };
        out.metrics = Object.assign(metrics, { walletNeeded, flashFee, netCost, collateralValue, leftover, fundId: fund && fund.id, fundLabel: fund && fund.label });
        out.isFeasible = true;
        out.badge = `${out.isDryRun ? "DRY RUN · " : ""}${collateral === "lp" ? "IOB.BTSXRP" : "BTS"} · ${funding === "flash" ? "Flash" : "Liquid"} · ${amt(borrow, XRP)}`;

        const steps = [];
        if (fund) steps.push(`Flash-borrow <strong>${amt(outlay, BTS)}</strong> from fund <code>${fund.id}</code> (${fund.label}).`);
        if (mint && mint.buy) steps.push(`Buy at least <strong>${amt(mint.buy.min, XRP)}</strong> for ${amt(mint.buy.btsIn, BTS)} in pool <code>${POOL.BTS_XRP}</code>.`);
        if (mint) steps.push(`Deposit up to <strong>${amt(mint.depBts, BTS)}</strong> + <strong>${amt(mint.depXrp, XRP)}</strong>${mint.xrpHeldUsed > 0n ? ` (${amt(mint.xrpHeldUsed, XRP)} of it held)` : ""} into pool <code>${POOL.BTS_XRP}</code> for <strong>~${amt(mint.deposit.shares, LP)}</strong>.`);
        steps.push(`Pledge <strong>${amt(pledge, colId)}</strong>${heldShares > 0n ? ` (${amt(heldShares, LP)} held)` : ""} to borrow <strong>${amt(borrow, XRP)}</strong> from offer <code>${offer.id}</code> for ${out.position.days} days.`);
        steps.push(`Sell it for <strong>~${amt(expectedBts, BTS)}</strong> in pool <code>${POOL.BTS_XRP}</code> (min ${amt(minBts, BTS)}).`);
        if (fund) steps.push(`Repay the flash loan: <strong>${amt(outlay + flashFee, BTS)}</strong> (fee ${amt(flashFee, BTS)}).`);
        const keep = [leftover.shares > 0n && amt(leftover.shares, LP), leftover.xrp > 0n && `~${amt(leftover.xrp, XRP)}`, leftover.bts > 0n && `~${amt(leftover.bts, BTS)}`].filter(Boolean);
        out.summary = `<h3>XRP Short</h3><p>${steps.map((s, i) => `${i + 1}. ${s}`).join("<br>")}</p>` +
            `<p><strong>Net BTS cost: ${netCost >= 0n ? amt(netCost, BTS) : `+${amt(-netCost, BTS)} received`}</strong>, for IOB.XRP collateral worth ~${amt(collateralValue, BTS)} now.` +
            (keep.length ? ` Left in the wallet: ${keep.join(", ")} (the deposit's tolerance).` : "") + `</p>`;
        return out;
    }

    return { OBJECTS, BTS_FEE_RESERVE, DEFAULT_SLIPPAGE_BPS, LOSS_WARN_BPS, marketFrom, spotOf, lossBps, shareValueBts, planMint, simulate };
});
