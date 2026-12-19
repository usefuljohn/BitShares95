/*
 * Chained refinance engine: rolls many credit deals into new ones in one atomic transaction.
 *
 * Simulates the selected deals in order, routing each to the first usable offer in priority order
 * (offers in the deal's own asset first, then the rest, swapping through the USDC/USDT pool when it crosses assets), recycling collateral freed by earlier
 * repays, and bridging BTS collateral gaps with one SameT flash loan around the whole bundle.
 * tests/fixtures/refinance holds the frozen reference cases (originally from the retired Python CLI).
 *
 * Browser: exposes window.RefinanceEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.RefinanceEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { big, bigMax, parseChainTime, poolSwapOutput, applyPoolSwap, collateralFor, flashFeeFor, selectFlashFund, op, FEE_RATE_DENOM } = FC;
    const SWAP_SLIPPAGE_PERMILLE = 990n; // min_to_receive = 99% of simulated output

    // Deals maturing within `horizonMs` of now (including overdue), soonest first.
    const selectExpiring = (deals, nowTime, horizonMs) => deals
        .filter((d) => parseChainTime(d.latest_repay_time).getTime() <= nowTime.getTime() + horizonMs)
        .sort((a, b) => (a.latest_repay_time < b.latest_repay_time ? -1 : a.latest_repay_time > b.latest_repay_time ? 1 : 0));

    const debtTotals = (deals) => deals.reduce((acc, d) => ((acc[d.debt_asset] = (acc[d.debt_asset] || 0n) + big(d.debt_amount)), acc), {});

    // Why nothing can be borrowed from `offer` right now, or null if it is usable.
    const offerUnusableReason = (offer, accountId, nowTime) =>
        offer.enabled === false ? "disabled"
        : offer.auto_disable_time && parseChainTime(offer.auto_disable_time) <= nowTime ? `auto-disabled at ${offer.auto_disable_time}`
        : (offer.acceptable_borrowers || []).length && !offer.acceptable_borrowers.some((b) => b[0] === accountId) ? `account ${accountId} is not on the borrower whitelist`
        : null;

    // (offer, collateralId) pairs to try for a deal, in priority order: offers in the deal's own asset
    // first, because they need no swap, each group keeping the order of `offers`. Each deal pledges its own collateral asset unless colPref forces one.
    const routeCandidates = (deal, offers, colPref) => {
        const colId = colPref || deal.collateral_asset;
        return [...offers.filter((o) => o.asset_type === deal.debt_asset), ...offers.filter((o) => o.asset_type !== deal.debt_asset)].map((o) => [o, colId]);
    };

    /*
     * Simulates refinancing `selectedDeals` and builds the op list.
     *
     * options: { colPref, strictCap, keepOrder, flashFunds }
     */
    function buildOperations(selectedDeals, offers, pool, userBalances, accountId, options = {}) {
        const colPref = options.colPref || null;
        const strictCap = !!options.strictCap;
        const keepOrder = !!options.keepOrder;
        if (!offers || offers.length === 0) {
            throw new Error("buildOperations needs at least one offer");
        }
        pool = pool ? { ...pool } : null;

        const simBal = Object.fromEntries(Object.entries(userBalances).map(([k, v]) => [k, big(v)]));
        const bal = (asset) => simBal[asset] || 0n;
        const simOffer = Object.fromEntries(offers.map((o) => [o.id, big(o.current_balance)]));

        let flashFunds = options.flashFunds || [];
        const flashAsset = flashFunds.length ? flashFunds[0].asset_type : null;
        flashFunds = flashFunds.filter((f) => f.asset_type === flashAsset && big(f.cap) > 0n);
        const flashCap = flashFunds.reduce((m, f) => bigMax(m, big(f.cap)), 0n);
        let flashAmt = 0n; // deepest simulated dip of flashAsset so far

        const res = {
            operations: [],
            rows: [],            // { deal, total, borrow, status, detail, offer_id, collateral_id, swap }
            included: [],
            skipped: [],         // [deal, reason, detail]
            repaid: {},          // asset_id -> principal repaid
            fees: {},            // asset_id -> credit fees paid
            borrowed: {},        // asset_id -> new principal borrowed
            collat_pledged: {},  // asset_id -> collateral pledged to new deals
            flash: null          // { fund_id, asset_id, amount, fee } when the flash bridge is used
        };
        const addTo = (map, key, amount) => { map[key] = (map[key] || 0n) + amount; };

        // Checks one route for one deal against the current simulated state without mutating it.
        function evaluate(deal, offer, colId) {
            const targetAsset = offer.asset_type;
            const repayAmt = big(deal.debt_amount);
            const creditFee = (repayAmt * big(deal.fee_rate) + FEE_RATE_DENOM - 1n) / FEE_RATE_DENOM;
            const freedAsset = deal.collateral_asset;
            const freedAmt = big(deal.collateral_amount);
            const ev = {
                offer,
                col_id: colId,
                repay_amt: repayAmt,
                credit_fee: creditFee,
                total: repayAmt + creditFee,
                borrow: 0n,
                is_cross_swap: targetAsset !== deal.debt_asset,
                status: "INCLUDED",
                detail: null
            };
            const total = ev.total;
            const fail = (status, detail) => {
                ev.status = status;
                ev.detail = detail;
                return ev;
            };

            // Determine needed borrow amount in target offer asset
            let borrowAmt = total;
            if (ev.is_cross_swap) {
                const poolAssets = pool ? [pool.asset_a, pool.asset_b] : [];
                if (!pool || !poolAssets.includes(targetAsset) || !poolAssets.includes(deal.debt_asset)) {
                    return fail("NO POOL", "swap pool unavailable");
                }
                let low = total, high = total * 2n, best = null;
                while (low <= high) {
                    const mid = (low + high) / 2n;
                    const guaranteedOut = (poolSwapOutput(pool, mid, targetAsset) * SWAP_SLIPPAGE_PERMILLE) / 1000n;
                    if (guaranteedOut >= total) {
                        best = mid;
                        high = mid - 1n;
                    } else {
                        low = mid + 1n;
                    }
                }
                if (best === null) {
                    return fail("NO POOL", "insufficient pool liquidity");
                }
                borrowAmt = best;
            }
            ev.borrow = borrowAmt;

            const minDeal = big(offer.min_deal_amount);
            if (borrowAmt < minDeal) {
                return fail("BELOW MIN", minDeal);
            }

            // Repay-first when wallet cash covers it; the repay then frees collateral and
            // (if borrowed from this offer) refills capacity before our borrow executes.
            const repayFirst = bal(deal.debt_asset) >= total;
            ev.repay_first = repayFirst;

            const refillsTarget = !strictCap && deal.offer_id === offer.id;
            const offerCap = simOffer[offer.id] + (repayFirst && refillsTarget ? repayAmt : 0n);
            if (borrowAmt > offerCap) {
                return fail("CAPACITY", offerCap);
            }

            const reqCol = collateralFor(offer, colId, borrowAmt);
            if (reqCol <= 0n) {
                return fail("BAD COLLATERAL", "not accepted by offer");
            }
            const colAvail = bal(colId) + (repayFirst && freedAsset === colId ? freedAmt : 0n);

            let newFlash = flashAmt;
            if (colId === flashAsset) {
                newFlash = bigMax(flashAmt, reqCol - colAvail);
                if (newFlash > flashCap) {
                    return fail("NO COLLATERAL", newFlash - flashCap);
                }
            } else if (reqCol > colAvail) {
                return fail("NO COLLATERAL", reqCol - colAvail);
            }

            if (newFlash > 0n) {
                const fund = selectFlashFund(flashFunds, newFlash);
                if (!fund) return fail("NO COLLATERAL", newFlash);
                const settled = bal(flashAsset)
                    + (freedAsset === flashAsset ? freedAmt : 0n)
                    - (colId === flashAsset ? reqCol : 0n);
                const feeDue = flashFeeFor(newFlash, fund.fee_rate);
                if (settled < feeDue) {
                    return fail("NO COLLATERAL", feeDue - settled);
                }
            }

            ev.req_col = reqCol;
            ev.flash_amt = newFlash;
            return ev;
        }

        // First fitting route for a deal in priority order, or the most informative failure.
        function evaluateDeal(deal) {
            const evs = routeCandidates(deal, offers, colPref).map(([o, c]) => evaluate(deal, o, c));
            const fit = evs.find((ev) => ev.status === "INCLUDED");
            if (fit) {
                return fit;
            }
            return evs.find((ev) => ev.status !== "BAD COLLATERAL") || evs[0];
        }

        function row(deal, ev, status, detail) {
            return {
                deal, total: ev.total, borrow: ev.borrow, status, detail,
                offer_id: ev.offer.id, collateral_id: ev.col_id, swap: ev.is_cross_swap
            };
        }

        // Emits the deal's ops and applies them to the simulated state.
        function commit(deal, ev) {
            const offer = ev.offer;
            const colId = ev.col_id;
            const targetAsset = offer.asset_type;
            const dealAsset = deal.debt_asset;
            const borrowAmt = ev.borrow;
            const reqCol = ev.req_col;
            const loopOps = [];

            const doRepay = () => {
                loopOps.push(op.creditRepay(accountId, deal.id, dealAsset, ev.repay_amt, ev.credit_fee));
                simBal[dealAsset] = bal(dealAsset) - ev.total;
                simBal[deal.collateral_asset] = bal(deal.collateral_asset) + big(deal.collateral_amount);
                if (!strictCap && deal.offer_id in simOffer) {
                    simOffer[deal.offer_id] += ev.repay_amt;
                }
            };

            const doBorrowAndSwap = () => {
                loopOps.push(op.creditBorrow(accountId, offer, borrowAmt, reqCol, colId));
                simOffer[offer.id] -= borrowAmt;
                simBal[colId] = bal(colId) - reqCol;
                if (ev.is_cross_swap) {
                    const out = applyPoolSwap(pool, borrowAmt, targetAsset);
                    const minReceive = (out * SWAP_SLIPPAGE_PERMILLE) / 1000n;
                    loopOps.push(op.poolSwap(accountId, pool.id, borrowAmt, targetAsset, minReceive, dealAsset));
                    // Conservatively assume only the guaranteed minimum arrives
                    simBal[dealAsset] = bal(dealAsset) + minReceive;
                } else {
                    simBal[dealAsset] = bal(dealAsset) + borrowAmt;
                }
            };

            if (ev.repay_first) {
                doRepay();
                doBorrowAndSwap();
            } else {
                doBorrowAndSwap();
                doRepay();
            }
            flashAmt = ev.flash_amt;

            res.operations.push(...loopOps);
            res.included.push(deal);
            addTo(res.repaid, dealAsset, ev.repay_amt);
            addTo(res.fees, dealAsset, ev.credit_fee);
            addTo(res.borrowed, targetAsset, borrowAmt);
            addTo(res.collat_pledged, colId, reqCol);
            res.rows.push(row(deal, ev, "INCLUDED", simOffer[offer.id]));
        }

        function skip(deal, ev) {
            res.skipped.push([deal, ev.status, ev.detail]);
            res.rows.push(row(deal, ev, ev.status, ev.detail));
        }

        const pending = [...selectedDeals];
        while (pending.length) {
            const evals = pending.map((deal) => [deal, evaluateDeal(deal)]);
            let chosen;
            if (keepOrder) {
                chosen = evals[0];
            } else {
                const fits = evals.filter(([, ev]) => ev.status === "INCLUDED");
                if (!fits.length) {
                    for (const [d, ev] of evals) skip(d, ev);
                    break;
                }
                chosen = fits.find(([, ev]) => ev.repay_first) || fits[0];
            }
            const [deal, ev] = chosen;
            pending.splice(pending.indexOf(deal), 1);
            if (ev.status === "INCLUDED") {
                commit(deal, ev);
            } else {
                skip(deal, ev);
            }
        }

        if (flashAmt > 0n) {
            const fund = selectFlashFund(flashFunds, flashAmt);
            const fee = flashFeeFor(flashAmt, fund.fee_rate);
            res.operations = [op.flashBorrow(accountId, fund.id, flashAmt, flashAsset)]
                .concat(res.operations, [op.flashRepay(accountId, fund.id, flashAmt, fee, flashAsset)]);
            simBal[flashAsset] = bal(flashAsset) - fee;
            res.flash = { fund_id: fund.id, asset_id: flashAsset, amount: flashAmt, fee };
        }

        res.final_offer_balances = simOffer;
        res.final_balances = simBal;
        return res;
    }

    return {
        SWAP_SLIPPAGE_PERMILLE,
        selectExpiring,
        debtTotals,
        offerUnusableReason,
        routeCandidates,
        buildOperations
    };
});
