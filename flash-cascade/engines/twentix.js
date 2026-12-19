/*
 * TWENTIX cascade engine: borrows USDC from offer 1.21.533 against TWENTIX.XUSDCLP shares (held or
 * freshly minted from TWENTIX + USDC in pool 1.19.248) or against TWENTIX itself, then swaps the
 * USDC back to TWENTIX in the same transaction.
 *
 * simulate(market, input) is pure and returns { badge, ops, summary, error }.
 * tests/fixtures/twentix-golden.json pins its output for a frozen market snapshot.
 *
 * Browser: exposes window.TwentixEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.TwentixEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { ID, POOL, big, bigMin, ceilDiv, amt, label, asset, reserves, poolSwapOutput, pairedAmount,
        collateralRatio, offerMaxBorrow, op } = FC;
    const TWX = ID.TWENTIX;
    const LP = ID.LP_TWENTIX_USDC;
    const USDC = ID.USDC;

    const OBJECTS = [FC.OFFER.USDC, POOL.TWENTIX_USDC, FC.dynamicId(LP)];

    const marketFrom = (o) => ({ offer: o[FC.OFFER.USDC], pool: o[POOL.TWENTIX_USDC], lpSupply: big((o[FC.dynamicId(LP)] || {}).current_supply) });

    // "0.5012 TWENTIX.XUSDCLP per 1 USDC": the offer's live collateral requirement.
    function ratioText(offer, collateralId, digits) {
        const r = collateralRatio(offer, collateralId);
        return r ? `${((Number(r.quote) / 10 ** asset(collateralId).precision) / (Number(r.base) / 10 ** asset(USDC).precision)).toFixed(digits)} ${label(collateralId)} per 1 USDC` : "not accepted";
    }

    // Pool rate, offer capacity and live collateral ratios for the market snapshot panel.
    function snapshot(m) {
        const [twx, usdc] = reserves(m.pool, TWX);
        const twxUnits = Number(twx) / 10 ** asset(TWX).precision;
        return {
            rate: twxUnits > 0 ? (Number(usdc) / 10 ** asset(USDC).precision) / twxUnits : 0,
            capacity: big(m.offer.current_balance),
            lpRatio: ratioText(m.offer, LP, 4),
            twxRatio: ratioText(m.offer, TWX, 2)
        };
    }

    const swapBack = (c, borrow) => {
        const twx = poolSwapOutput(c.m.pool, borrow, USDC);
        return { twx, op: op.poolSwap(c.account, POOL.TWENTIX_USDC, borrow, USDC, (twx * 990n) / 1000n, TWX) };
    };

    const fail = (c, message) => ((c.out.error = message), null);

    // Pledge held LP shares.
    function lpRoll(c) {
        const { offer } = c, held = c.bal(LP), min = big(offer.min_deal_amount);
        const [borrow, reqCol] = offerMaxBorrow(offer, LP, held, c.cap);
        if (borrow < min) return fail(c, `${label(LP)} balance too low. Minimum deal: ${amt(min, USDC)}. Max borrow possible: ${amt(borrow, USDC)}.`);
        const swap = swapBack(c, borrow);
        c.out.summary = `<h3>TWENTIX/USDC LP Collateral Roll</h3>
            <p>Pledging <strong>${amt(reqCol, LP)}</strong> of held <strong>${amt(held, LP)}</strong> to borrow <strong>${amt(borrow, USDC)}</strong> via offer ${offer.id},
            then swapping it back to <strong>~${amt(swap.twx, TWX)}</strong> via pool ${POOL.TWENTIX_USDC} to increase liquid balance.<br>
            <span class="summary-note">📊 Live offer ratio: ${ratioText(offer, LP, 4)}</span></p>`;
        return [op.creditBorrow(c.account, offer, borrow, reqCol, LP), swap.op];
    }

    // Mint LP shares from held TWENTIX + USDC, then pledge them.
    function lpBootstrap(c) {
        const { offer, m } = c, twxBal = c.bal(TWX), usdcBal = c.bal(USDC);
        if (twxBal <= 0n) return fail(c, "No TWENTIX balance to mint TWENTIX/USDC LP shares with.");
        const r = collateralRatio(offer, LP);
        if (!r) return fail(c, `Credit offer ${offer.id} does not accept ${label(LP)} as collateral.`);

        const target = bigMin(c.cap, big(offer.current_balance)), supply = m.lpSupply || 0n;
        const reqLp = (ceilDiv(target * r.quote, r.base) * 1002n) / 1000n;
        const [poolTwx] = reserves(m.pool, TWX);
        let twxNeeded = ceilDiv(reqLp * poolTwx, supply > 0n ? supply : 1n);
        let usdcToUse = pairedAmount(m.pool, twxNeeded, TWX, true);
        if (usdcBal > 0n && usdcToUse > usdcBal) {
            usdcToUse = usdcBal;
            twxNeeded = pairedAmount(m.pool, usdcBal, USDC, true);
        }
        if (twxNeeded > twxBal) {
            twxNeeded = twxBal;
            usdcToUse = pairedAmount(m.pool, twxBal, TWX, true);
        }
        const minted = supply > 0n && poolTwx > 0n ? (twxNeeded * supply) / poolTwx : reqLp;
        const [borrow, reqCol] = offerMaxBorrow(offer, LP, (minted * 999n) / 1000n, c.cap);
        if (borrow < big(offer.min_deal_amount)) return fail(c, `Minted ${label(LP)} shares too low to borrow the minimum deal of ${amt(big(offer.min_deal_amount), USDC)}.`);

        const depTwx = (twxNeeded * 999n) / 1000n, depUsdc = (usdcToUse * 999n) / 1000n;
        const swap = swapBack(c, borrow);
        c.out.summary = `<h3>TWENTIX/USDC LP Bootstrap</h3>
            <p>Depositing <strong>${amt(depTwx, TWX)}</strong> + <strong>${amt(depUsdc, USDC)}</strong> into pool ${POOL.TWENTIX_USDC} to mint LP shares,
            pledging <strong>${amt(reqCol, LP)}</strong> to borrow <strong>${amt(borrow, USDC)}</strong> via offer ${offer.id},
            then swapping back to <strong>~${amt(swap.twx, TWX)}</strong> to restore liquidity.<br>
            <span class="summary-note">📊 Live offer ratio: ${ratioText(offer, LP, 4)}</span></p>`;
        return [op.poolDeposit(c.account, m.pool, { [TWX]: depTwx, [USDC]: depUsdc }), op.creditBorrow(c.account, offer, borrow, reqCol, LP), swap.op];
    }

    // Pledge held TWENTIX directly.
    function twentixCollateral(c) {
        const { offer } = c;
        if (!collateralRatio(offer, TWX)) return fail(c, `Credit offer ${offer.id} does not accept TWENTIX directly as collateral. Use TWENTIX/USDC LP Staking.`);
        const [borrow, reqCol] = offerMaxBorrow(offer, TWX, c.bal(TWX), c.cap);
        if (borrow < big(offer.min_deal_amount)) return fail(c, `TWENTIX balance too low. Minimum deal: ${amt(big(offer.min_deal_amount), USDC)}.`);
        const swap = swapBack(c, borrow);
        c.out.summary = `<h3>Single-Asset TWENTIX Collateral</h3>
            <p>Pledging <strong>${amt(reqCol, TWX)}</strong> from held balance to borrow <strong>${amt(borrow, USDC)}</strong> via offer ${offer.id},
            then swapping it back to <strong>~${amt(swap.twx, TWX)}</strong> via pool ${POOL.TWENTIX_USDC}.<br>
            <span class="summary-note">📊 Live offer ratio: ${ratioText(offer, TWX, 2)}</span></p>`;
        return [op.creditBorrow(c.account, offer, borrow, reqCol, TWX), swap.op];
    }

    /*
     * market: { offer (USDC offer), pool (TWENTIX/USDC), lpSupply (BigInt) }
     * input:  { account, balances, mode ("twentix-lp" | "direct-twentix"), forceBootstrap, requestedBorrow (BigInt) }
     */
    function simulate(market, input) {
        const c = { m: market, offer: market.offer, account: input.account, bal: (id) => big(input.balances[id]), cap: input.requestedBorrow, out: { summary: "", error: null } };
        const direct = input.mode === "direct-twentix";
        const rolling = !direct && c.bal(LP) > 0n && !input.forceBootstrap;
        const badge = direct ? "Single-Asset TWENTIX" : rolling ? "TWENTIX LP: Direct Collateral" : "TWENTIX LP: LP Bootstrap";
        const ops = direct ? twentixCollateral(c) : rolling ? lpRoll(c) : lpBootstrap(c);
        return Object.assign({ badge, ops }, c.out);
    }

    return { OBJECTS, marketFrom, snapshot, simulate };
});
