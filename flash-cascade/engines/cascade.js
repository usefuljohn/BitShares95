/*
 * Leverage cascade engine: borrows USDT or USDC from a credit offer against LP shares, BTS or
 * BTWTY.BTC, and swaps the proceeds to BTS, all in one transaction (with a SameT BTS flash loan
 * where collateral has to be minted or bridged).
 *
 * simulate(market, input) is pure: it returns { badge, ops, summary, diag, error } and never
 * touches the DOM. tests/fixtures/cascade-golden.json pins its output for a frozen market snapshot.
 *
 * Browser: exposes window.CascadeEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.CascadeEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { ID, POOL, OFFER, big, dynamicId, bigMin, ceilDiv, amt, label, reserves, poolSwapOutput, pairedAmount,
        collateralRatio, collateralFor, offerMaxBorrow, offersMaxBorrow, splitBorrow, selectFlashFund, flashFeeFor, op } = FC;

    const BTS_FEE_RESERVE = 100n * 100000n; // 100 BTS kept for network fees
    const BUY_SLIPPAGE_BPS = 100n;          // 1%: the pair bought with BTS is sized on this worst case
    const ROUTE_USDT = "USDT &rarr; BTS via pool 1.19.48";
    const ROUTE_USDC = "USDC &rarr; USDT (1.19.211) &rarr; BTS (1.19.48)";
    const ROUTE_EUR = "bitEUR &rarr; BTS via pool 1.19.59";
    // Assets Cascade can borrow, by the panel's names; each borrows from FC.OFFER_ORDER[asset] in order
    const BORROW = { USDT: ID.USDT, USDC: ID.USDC, EUR: ID.BITEUR };
    const TAGS = { [ID.USDT]: "", [ID.USDC]: " (USDC)", [ID.BITEUR]: " (bitEUR)" };

    // LP strategies: the share asset, its pool, and the asset paired with BTS in that pool.
    const LP = {
        [ID.LP_BTS_BTC]: { name: "BTC LP", pool: POOL.BTS_BTC, pair: ID.BTC },
        [ID.LP_BTS_USDT]: { name: "USDT LP", pool: POOL.BTS_USDT, pair: ID.USDT },
        [ID.LP_BTS_XRP]: { name: "XRP LP", pool: POOL.BTS_XRP, pair: ID.IOB_XRP },
        [ID.LP_BTS_XLM]: { name: "XLM LP", pool: POOL.BTS_XLM, pair: ID.IOB_XLM },
        [ID.LP_BTS_TWENTIX]: { name: "TWENTIX LP", pool: POOL.BTS_TWENTIX, pair: ID.TWENTIX }
    };

    // Strategies: "lp" pledges the LP share named by input.lpId (held, or minted from BTS + the pool's
    // other asset); "direct-bts" / "direct-btc" pledge that asset itself.
    const MODE_COLLATERAL = { "direct-bts": ID.BTS, "direct-btc": ID.BTC };
    // Mode names from before the rename (saved goldens still use them): [mode, lpId]
    const LEGACY_MODES = { "auto": ["lp", ID.LP_BTS_BTC], "direct-usdt-lp": ["lp", ID.LP_BTS_USDT] };
    // Collateral asset a { mode, lpId } input pledges; anything unknown falls back to the BTC LP.
    function collateralOf(input) {
        const [mode, lpId] = LEGACY_MODES[input.mode] || [input.mode, input.lpId];
        if (mode === "lp") return LP[lpId] ? lpId : ID.LP_BTS_BTC;
        return MODE_COLLATERAL[mode] || ID.LP_BTS_BTC;
    }

    // Chain objects the simulation reads, and the market built from them (objects keyed by id).
    const LP_POOLS = [...new Set(Object.values(LP).map((lp) => lp.pool))];
    const OBJECTS = [...new Set([OFFER.USDT, OFFER.USDC, OFFER.USDC_30D, OFFER.BITEUR, POOL.BTS_USDT, POOL.BTS_BTC, POOL.USDC_USDT, POOL.BTS_EUR,
        ...LP_POOLS, ...Object.keys(LP).map(dynamicId)])].concat(FC.FLASH_FUNDS.map((f) => f.id));

    function marketFrom(o) {
        return {
            offers: { [ID.USDT]: o[OFFER.USDT], [ID.USDC]: o[OFFER.USDC], [ID.BITEUR]: o[OFFER.BITEUR] },
            // Per asset, the priority offer then the enabled offers BTS collateral spills over to
            offerChain: Object.fromEntries(Object.entries(FC.OFFER_ORDER).map(([aid, ids]) =>
                [aid, ids.map((id) => o[id]).filter((x, i) => x && (i === 0 || x.enabled !== false))])),
            pools: Object.fromEntries([POOL.BTS_USDT, POOL.BTS_BTC, POOL.USDC_USDT, POOL.BTS_EUR, ...LP_POOLS].map((id) => [id, o[id]])),
            lpSupply: Object.fromEntries(Object.keys(LP).map((lp) => [lp, big((o[dynamicId(lp)] || {}).current_supply)])),
            funds: FC.flashFundsFrom(o)
        };
    }

    const diag = (isFeasible, offer, borrowFormatted, collateralFormatted, flashLoanFormatted, flashFundSubtext, walletBalanceFormatted, solvencySubtext, remedy, swapProceedsFormatted = "--", swapRouteSubtext = "--", netDeficitFormatted = "--") => ({ isFeasible, offerId: offer.id, swapProceedsFormatted, swapRouteSubtext, netDeficitFormatted, borrowFormatted, collateralFormatted, flashLoanFormatted, flashFundSubtext, walletBalanceFormatted, solvencySubtext, remedy });
    const fail = (c, message, d) => ((c.out.diag = d), (c.out.error = message), null);

    // USD prices of BTS and BTWTY.BTC from the BTS/USDT and BTS/BTC pools.
    function prices(m) {
        const [usdt, btsInUsdt] = reserves(m.pools[POOL.BTS_USDT], ID.USDT);
        const [btc, btsInBtc] = reserves(m.pools[POOL.BTS_BTC], ID.BTC);
        const bts = btsInUsdt === 0n ? 0 : Number(usdt) / Number(btsInUsdt) / 10;
        const btcUsd = btc === 0n ? 0 : (Number(btsInBtc) / Number(btc)) * 1000 * bts;
        return { bts, btc: btcUsd };
    }

    // USDC/USDT spot rate of pool 1.19.211, or null when a side is empty.
    function usdcUsdtSpot(pool) {
        const [usdc, usdt] = reserves(pool, ID.USDC);
        if (usdc <= 0n || usdt <= 0n) return null;
        const spot = Number(usdt) / Number(usdc);
        return { spot, spreadPct: (1 - spot) * 100 };
    }

    /*
     * Ops that sell `borrow` of the borrowed stablecoin for BTS. USDC goes USDC -> USDT -> BTS; hop 2
     * sells the full expected USDT only when held USDT can cushion hop 1's slippage, else its floor.
     */
    function sellForBts(c, borrow) {
        if (c.borrowId === ID.BITEUR) {
            const bts = poolSwapOutput(c.m.pools[POOL.BTS_EUR], borrow, ID.BITEUR);
            return { bts, route: ROUTE_EUR, notice: "", ops: [op.poolSwap(c.account, POOL.BTS_EUR, borrow, ID.BITEUR, (bts * 95n) / 100n, ID.BTS)] };
        }
        const usdtPool = c.m.pools[POOL.BTS_USDT];
        if (!c.usdc) {
            const bts = poolSwapOutput(usdtPool, borrow, ID.USDT);
            return { bts, route: ROUTE_USDT, notice: "", ops: [op.poolSwap(c.account, POOL.BTS_USDT, borrow, ID.USDT, (bts * 95n) / 100n, ID.BTS)] };
        }
        const expectedUsdt = poolSwapOutput(c.m.pools[POOL.USDC_USDT], borrow, ID.USDC);
        const minUsdt = (expectedUsdt * 990n) / 1000n;
        const cushioned = c.bal(ID.USDT) >= expectedUsdt - minUsdt;
        const hop2 = cushioned ? expectedUsdt : minUsdt;
        const bts = poolSwapOutput(usdtPool, hop2, ID.USDT);
        return {
            bts,
            route: ROUTE_USDC,
            notice: cushioned ? "" : `<br><span class="summary-note">🛡️ Hop 2 sells the guaranteed hop 1 floor (${amt(hop2, ID.USDT)}) so a pool imbalance can't fail the transaction.</span>`,
            ops: [
                op.poolSwap(c.account, POOL.USDC_USDT, borrow, ID.USDC, minUsdt, ID.USDT),
                op.poolSwap(c.account, POOL.BTS_USDT, hop2, ID.USDT, (bts * 95n) / 100n, ID.BTS)
            ]
        };
    }

    // Pledge LP shares already held.
    function lpRoll(c, lpId) {
        const { offer, borrowId } = c;
        const lp = LP[lpId];
        const held = c.bal(lpId);
        const min = big(offer.min_deal_amount);
        const [borrow, reqCol] = offerMaxBorrow(offer, lpId, held, c.cap);
        if (borrow < min) {
            return fail(c, `${lp.name} balance too low. Minimum deal: ${amt(min, borrowId)}. Max borrow possible: ${amt(borrow, borrowId)}.`, diag(false, offer,
                amt(min, borrowId), amt(held, lpId), "0.00 BTS (Direct)", `Held ${label(lpId)}`, amt(held, lpId), "LP balance below min deal",
                `Your held ${amt(held, lpId)} can only borrow ${amt(borrow, borrowId)}, below the offer minimum of ${amt(min, borrowId)}. Mint more LP shares or choose another strategy.`));
        }
        const sell = sellForBts(c, borrow);
        c.out.summary = `<h3>${lp.name} Collateral Roll${c.tag}</h3>
            <p>Using held <strong>${amt(held, lpId)}</strong> to borrow <strong>${amt(borrow, borrowId)}</strong> via offer ${offer.id},
            then swapping it to <strong>~${amt(sell.bts, ID.BTS)}</strong> (${sell.route}) to increase liquid balance.${sell.notice}</p>`;
        c.out.diag = diag(true, offer, amt(borrow, borrowId), amt(reqCol, lpId), "0.00 BTS (Direct Roll)", "Held LP collateral roll", amt(held, lpId), "Surplus collateral", "Collateral roll is fully solvent and uses held LP shares.", `+${amt(sell.bts, ID.BTS)}`, sell.route, "0.00 BTS (Pure Gain)");
        return [op.creditBorrow(c.account, offer, borrow, reqCol, lpId), ...sell.ops];
    }

    /*
     * Smallest BTS sale into `pool` whose guaranteed output (after fees, at BUY_SLIPPAGE_BPS worst case)
     * is at least `want` of the pool's other asset: { btsIn, minOut, poolAfter } with poolAfter the pool
     * after the expected swap, or null when the pool can't supply that much.
     */
    function buyWithBts(pool, want) {
        const [, pairReserve] = reserves(pool, ID.BTS);
        if (want <= 0n || want >= pairReserve) return null;
        const minOut = (x) => (poolSwapOutput(pool, x, ID.BTS) * (10000n - BUY_SLIPPAGE_BPS)) / 10000n;
        let lo = 1n, hi = 1n;
        while (minOut(hi) < want) {
            hi *= 2n;
            if (hi > 1n << 100n) return null;
        }
        while (lo < hi) {
            const mid = (lo + hi) / 2n;
            if (minOut(mid) >= want) hi = mid;
            else lo = mid + 1n;
        }
        const poolAfter = Object.assign({}, pool);
        FC.applyPoolSwap(poolAfter, lo, ID.BTS);
        return { btsIn: lo, minOut: minOut(lo), poolAfter };
    }

    // `pool` with `amounts` ({ assetId: units }) added to its reserves, as after a deposit.
    function withDeposit(pool, amounts) {
        const out = Object.assign({}, pool);
        out.balance_a = (big(pool.balance_a) + (amounts[pool.asset_a] || 0n)).toString();
        out.balance_b = (big(pool.balance_b) + (amounts[pool.asset_b] || 0n)).toString();
        return out;
    }

    /*
     * Mint LP shares from held BTS + pair asset (flash-borrowing the BTS side when needed), then pledge
     * them. With c.buyPair, a pair shortfall is bought with BTS in the same pool first.
     */
    function lpBootstrap(c, lpId) {
        const { offer, borrowId, m } = c;
        const lp = LP[lpId];
        const pairId = lp.pair;
        const pool = m.pools[lp.pool];
        const supply = m.lpSupply[lpId] || 0n;
        const pairBal = c.bal(pairId);
        const btsBal = c.bal(ID.BTS);
        const min = big(offer.min_deal_amount);

        if (!pool) {
            return fail(c, `Pool ${lp.pool} could not be read.`, diag(false, offer,
                `-- ${label(borrowId)}`, "Pool unavailable", "--", `Pool ${lp.pool}`, amt(pairBal, pairId), "Market data missing",
                `Pool ${lp.pool} could not be read. Refresh and try again.`));
        }
        if (pairBal <= 0n && !c.buyPair) {
            return fail(c, `No ${label(pairId)} balance to mint ${lp.name} shares with.`, diag(false, offer,
                `-- ${label(borrowId)}`, `No ${label(pairId)}`, "--", `Need ${label(pairId)} to mint LP`, amt(0n, pairId), `Zero ${label(pairId)} balance`,
                `No ${label(pairId)} balance to mint ${lp.name} shares with. Switch to Single-Asset BTS or deposit ${label(pairId)}.`));
        }

        const target = bigMin(c.cap, big(offer.current_balance));
        const r = collateralRatio(offer, lpId);
        if (!r) {
            return fail(c, `Credit offer ${offer.id} does not accept ${label(lpId)} as collateral.`, diag(false, offer,
                `-- ${label(borrowId)}`, "LP not accepted", "--", `Offer does not accept ${label(lpId)}`, amt(pairBal, pairId), "Incompatible offer collateral",
                `Credit offer ${offer.id} does not accept ${label(lpId)} as collateral.`));
        }

        // LP shares (plus 0.2%) the target borrow needs, and the BTS + pair deposit that mints them
        const reqLp = (ceilDiv(target * r.quote, r.base) * 1002n) / 1000n;
        const [poolBts] = reserves(pool, ID.BTS);
        let btsNeeded = ceilDiv(reqLp * poolBts, supply > 0n ? supply : 1n);
        let pairToUse = pairedAmount(pool, btsNeeded, ID.BTS);
        // Pair shortfall bought with BTS first (c.buyPair); the deposit then uses only the guaranteed amount
        let buy = null;
        if (pairToUse > pairBal && c.buyPair) {
            buy = buyWithBts(pool, pairToUse - pairBal);
            if (!buy) {
                return fail(c, `Pool ${lp.pool} can't supply ${amt(pairToUse - pairBal, pairId)}.`, diag(false, offer,
                    amt(target, borrowId), `Mint ${label(lpId)}`, "--", `Buy ${label(pairId)} in pool ${lp.pool}`, amt(pairBal, pairId), "Pool too shallow",
                    `Buying ${amt(pairToUse - pairBal, pairId)} would drain pool ${lp.pool}. Reduce the target borrow.`));
            }
            pairToUse = pairBal + buy.minOut;
            btsNeeded = pairedAmount(buy.poolAfter, pairToUse, pairId);
        } else if (pairToUse > pairBal) {
            pairToUse = pairBal;
            btsNeeded = pairedAmount(pool, pairBal, pairId);
        }
        const depositPool = buy ? buy.poolAfter : pool;
        const [depositPoolBts] = buy ? reserves(depositPool, ID.BTS) : [poolBts];
        const minted = supply > 0n && depositPoolBts > 0n ? (btsNeeded * supply) / depositPoolBts : reqLp;
        const mintedBuffered = (minted * 999n) / 1000n;
        const depBts = (btsNeeded * 999n) / 1000n;
        const depPair = (pairToUse * 999n) / 1000n;
        const deposit = op.poolDeposit(c.account, pool, { [ID.BTS]: depBts, [pairId]: depPair });
        const depositText = `<strong>${amt(depBts, ID.BTS)}</strong> + <strong>${amt(depPair, pairId)}</strong>`;
        const walletText = `${amt(btsBal, ID.BTS)} / ${amt(pairBal, pairId)}`;
        const buyIn = buy ? buy.btsIn : 0n;
        const buyOps = buy ? [op.poolSwap(c.account, lp.pool, buy.btsIn, ID.BTS, buy.minOut, pairId)] : [];
        const buyText = buy ? `Selling <strong>${amt(buy.btsIn, ID.BTS)}</strong> for at least <strong>${amt(buy.minOut, pairId)}</strong> in pool ${lp.pool}, then depositing` : "Depositing";
        // The borrowed asset is sold after the buy and deposit; when that route crosses the LP's pool, price it there
        const sellFor = (borrow) => sellForBts(buy ? Object.assign({}, c, { m: Object.assign({}, m, { pools: Object.assign({}, m.pools,
            { [lp.pool]: withDeposit(buy.poolAfter, { [ID.BTS]: depBts, [pairId]: depPair }) }) }) }) : c, borrow);

        // Held BTS covers the deposit (and the pair purchase): no flash loan
        if (!c.forceFlash && btsBal >= btsNeeded + buyIn + BTS_FEE_RESERVE) {
            const [borrow, reqCol] = offerMaxBorrow(offer, lpId, mintedBuffered, c.cap);
            if (borrow >= min) {
                const sell = sellFor(borrow);
                c.out.summary = `<h3>Direct ${lp.name} Bootstrap${c.tag}</h3>
                    <p>Held BTS covers the ${buy ? "purchase and " : ""}deposit, so no flash loan is needed. ${buyText} ${depositText} into pool ${lp.pool} to mint LP shares,
                    borrowing <strong>${amt(borrow, borrowId)}</strong> against them, then swapping to <strong>~${amt(sell.bts, ID.BTS)}</strong> (${sell.route}).${sell.notice}</p>`;
                c.out.diag = diag(true, offer,
                    amt(borrow, borrowId), `Mint ${amt(reqCol, lpId)}`, "0.00 BTS (Direct Held)", buy ? `Funded from held BTS (buys ${label(pairId)})` : `Funded from held BTS + ${label(pairId)}`,
                    walletText, "Direct bootstrap solvent", buy ? `Held BTS buys the ${label(pairId)} side and mints the LP collateral without a flash loan.` : `Held BTS and ${label(pairId)} mint the LP collateral without a flash loan.`,
                    `~${amt(sell.bts, ID.BTS)}`, sell.route, `~${amt(depBts + buyIn > sell.bts ? depBts + buyIn - sell.bts : 0n, ID.BTS)}`);
                return [...buyOps, deposit, op.creditBorrow(c.account, offer, borrow, reqCol, lpId), ...sell.ops];
            }
        }

        // Flash-borrow the BTS side and the pair purchase (+5%)
        const flash = ((btsNeeded + buyIn) * 105n) / 100n;
        const fund = selectFlashFund(m.funds, flash);
        if (!fund) {
            return fail(c, `No flash loan fund has enough balance to cover ${amt(flash, ID.BTS)}.`, diag(false, offer,
                amt(target, borrowId), `Mint ${label(lpId)}`, amt(flash, ID.BTS), "No fund with enough balance", amt(btsBal, ID.BTS), "Flash fund shortage",
                `No SameT flash fund can lend ${amt(flash, ID.BTS)}. Reduce the target borrow.`));
        }
        const fee = flashFeeFor(flash, fund.fee_rate);
        const [borrow, reqCol] = offerMaxBorrow(offer, lpId, mintedBuffered, c.cap);
        if (borrow < min) {
            return fail(c, `Minted LP shares too low to borrow the minimum deal of ${amt(min, borrowId)}.`, diag(false, offer,
                amt(min, borrowId), "Minted LP too low", amt(flash, ID.BTS), `Fund ${fund.id}`, amt(pairBal, pairId), "Minted shares below min deal",
                `Minting ${amt(mintedBuffered, lpId)} is too little to borrow the offer minimum of ${amt(min, borrowId)}. Deposit more ${label(pairId)}.`));
        }
        const sell = sellFor(borrow);
        const deficit = btsNeeded + buyIn + fee + BTS_FEE_RESERVE - sell.bts;
        const flashText = `Fund ${fund.id} (fee ${amt(fee, ID.BTS)})`;
        if (btsBal < deficit) {
            const short = deficit - btsBal;
            return fail(c, `BTS balance too low. Required: ${amt(deficit, ID.BTS)}. Available: ${amt(btsBal, ID.BTS)}. Shortfall: ${amt(short, ID.BTS)}.`, diag(false, offer,
                amt(borrow, borrowId), `Mint ${amt(reqCol, lpId)}`, amt(flash, ID.BTS), flashText, amt(btsBal, ID.BTS), `Short by ${amt(short, ID.BTS)}`,
                `The cascade needs ${amt(deficit, ID.BTS)} from the wallet, which holds ${amt(btsBal, ID.BTS)}. Shortfall: ${amt(short, ID.BTS)}.`,
                `~${amt(sell.bts, ID.BTS)}`, sell.route, `~${amt(deficit, ID.BTS)}`));
        }
        c.out.diag = diag(true, offer,
            amt(borrow, borrowId), `Mint ${amt(reqCol, lpId)}`, amt(flash, ID.BTS), flashText, walletText, `Surplus: +${amt(btsBal - deficit, ID.BTS)}`,
            `Flash ${lp.name} bootstrap is fully solvent. Ready to sign and broadcast.`,
            `~${amt(sell.bts, ID.BTS)}`, sell.route, `~${amt(deficit, ID.BTS)}`);
        c.out.summary = `<h3>Flash ${lp.name} Bootstrap${c.tag}</h3>
            <p>Flash-borrowing <strong>${amt(flash, ID.BTS)}</strong>${buy ? `. ${buyText}` : " and depositing"} ${depositText} into pool ${lp.pool} to mint LP shares,
            borrowing <strong>${amt(borrow, borrowId)}</strong> against them and swapping back to BTS (${sell.route}) to repay the flash loan.
            Net cost from account: <strong>${amt(deficit - BTS_FEE_RESERVE, ID.BTS)}</strong>.${sell.notice}</p>`;
        return [
            op.flashBorrow(c.account, fund.id, flash),
            ...buyOps,
            deposit,
            op.creditBorrow(c.account, offer, borrow, reqCol, lpId),
            ...sell.ops,
            op.flashRepay(c.account, fund.id, flash, fee)
        ];
    }

    // Pledge BTS directly: the largest whole-unit borrow (down to the offer minimum) that held BTS,
    // or a flash loan plus held BTS for the repayment gap, can carry. The borrow drains the priority
    // offer first and spills the rest onto the next offers in c.offers, one credit deal per offer.
    function btsCollateral(c) {
        const { offer, borrowId, m } = c;
        const btsBal = c.bal(ID.BTS);
        if (!collateralRatio(offer, ID.BTS)) {
            return fail(c, "Credit offer does not accept BTS as collateral.", diag(false, offer,
                `-- ${label(borrowId)}`, "BTS not accepted", "--", "Offer does not accept BTS", amt(btsBal, ID.BTS), "Incompatible collateral",
                `Credit offer ${offer.id} does not accept BTS as collateral. Choose another strategy.`));
        }
        const offers = c.offers.filter((o) => collateralRatio(o, ID.BTS));
        const min = offers.reduce((lo, o) => bigMin(lo, big(o.min_deal_amount)), big(offer.min_deal_amount));
        const maxBorrow = bigMin(offers.reduce((sum, o) => sum + big(o.current_balance), 0n), c.cap);
        if (maxBorrow < min) {
            return fail(c, `Target borrow ${amt(maxBorrow, borrowId)} is below the offer minimum deal of ${amt(min, borrowId)}.`, diag(false, offer,
                amt(maxBorrow, borrowId), "Below min deal", "--", `Min deal: ${amt(min, borrowId)}`, amt(btsBal, ID.BTS), "Deal size too low",
                `Target borrow ${amt(maxBorrow, borrowId)} is below the offer minimum deal of ${amt(min, borrowId)}. Increase the target borrow.`));
        }

        const unit = 10n ** BigInt(FC.asset(borrowId).precision);
        const steps = [];
        for (let b = (maxBorrow / unit) * unit; b >= ceilDiv(min, unit) * unit; b -= unit) steps.push(b);
        if (!steps.includes(min)) steps.push(min);

        // null when `borrow` can't be split across the offers' balances and minimum deals
        const evalStep = (borrow) => {
            const legs = splitBorrow(offers, borrow);
            if (!legs) return null;
            for (const leg of legs) leg.col = collateralFor(leg.offer, ID.BTS, leg.amount);
            const col = legs.reduce((sum, leg) => sum + leg.col, 0n);
            const sell = sellForBts(c, borrow);
            const flash = (col * 105n) / 100n;
            const fund = selectFlashFund(m.funds, flash);
            const fee = flashFeeFor(flash, fund ? fund.fee_rate : 20);
            const deficit = col + fee + BTS_FEE_RESERVE - sell.bts;
            return { borrow, legs, col, sell, flash, fund, fee, deficit };
        };

        let best = null;
        let fundShortage = false;
        let minDeficit = null;
        for (const borrow of steps) {
            const s = evalStep(borrow);
            if (!s) continue;
            if (!c.forceFlash && btsBal >= s.col + BTS_FEE_RESERVE) {
                best = { borrow, legs: s.legs, col: s.col, sell: s.sell, fee: 0n };
                break;
            }
            if (!s.fund) {
                fundShortage = true;
                continue;
            }
            if (minDeficit === null || s.deficit < minDeficit) minDeficit = s.deficit;
            if (btsBal >= s.deficit) {
                best = s;
                break;
            }
        }

        if (!best) {
            const first = steps.reduce((s, b) => s || evalStep(b), null);
            if (!first) {
                return fail(c, `No borrow between ${amt(min, borrowId)} and ${amt(maxBorrow, borrowId)} fits the offers' balances and minimum deals.`, diag(false, offer,
                    amt(maxBorrow, borrowId), "--", "--", "--", amt(btsBal, ID.BTS), "Offer capacity",
                    `Offers ${offers.map((o) => o.id).join(", ")} can't take this amount. Change the target borrow.`));
            }
            const { borrow, col, sell, flash, fund, fee, deficit } = first;
            let remedy;
            if (fundShortage && minDeficit === null) {
                remedy = `No SameT flash fund can lend ${amt(flash, ID.BTS)}. Try a smaller target borrow.`;
            } else if (minDeficit !== null && btsBal < minDeficit) {
                remedy = `Your wallet has ${amt(btsBal, ID.BTS)} but needs ~${amt(minDeficit, ID.BTS)} to cover the repayment gap. Deposit at least ${amt(minDeficit - btsBal, ID.BTS)}, or reduce the deal size.`;
            } else {
                remedy = `Not enough BTS to cover the collateral gap for the minimum deal of ${amt(min, borrowId)}.`;
            }
            c.out.diag = diag(false, offer,
                amt(borrow, borrowId), amt(col, ID.BTS), amt(flash, ID.BTS), `Fund ${fund ? fund.id : "1.20.23"} (fee ${amt(fee, ID.BTS)})`,
                amt(btsBal, ID.BTS), `Short by ${amt(deficit > btsBal ? deficit - btsBal : 0n, ID.BTS)}`, remedy,
                `~${amt(sell.bts, ID.BTS)}`, sell.route, `~${amt(deficit, ID.BTS)}`);
            return null;
        }

        const { borrow, legs, col, sell, flash, fund, fee } = best;
        const net = col + fee + BTS_FEE_RESERVE - sell.bts;
        const via = legs.length === 1 ? `offer ${legs[0].offer.id}`
            : `offers ${legs.map((leg) => `${leg.offer.id} (${amt(leg.amount, borrowId)})`).join(" then ")}`;
        c.out.diag = diag(true, { id: legs.map((leg) => leg.offer.id).join(" + ") },
            amt(borrow, borrowId), amt(col, ID.BTS), fund ? amt(flash, ID.BTS) : "0.00 BTS (Direct Held)",
            fund ? `Fund ${fund.id} (fee ${amt(fee, ID.BTS)})` : "Funded from held wallet balance", amt(btsBal, ID.BTS),
            `Surplus: +${amt(btsBal - net, ID.BTS)}`,
            fund ? "Flash loan and swap route are fully solvent. Ready to sign and broadcast." : "Held BTS covers the collateral. No flash loan required.",
            `~${amt(sell.bts, ID.BTS)}`, sell.route, fund ? `~${amt(net, ID.BTS)}` : "0.00 BTS (Direct)");
        const borrowOps = legs.map((leg) => op.creditBorrow(c.account, leg.offer, leg.amount, leg.col, ID.BTS));
        if (!fund) {
            c.out.summary = `<h3>Single-Asset BTS Collateral${c.tag}</h3>
                <p>Held BTS covers the collateral, so no flash loan is needed. Pledging <strong>${amt(col, ID.BTS)}</strong> to borrow <strong>${amt(borrow, borrowId)}</strong> via ${via},
                then swapping back to <strong>~${amt(sell.bts, ID.BTS)}</strong> (${sell.route}) to restore liquid balance.${sell.notice}</p>`;
            return [...borrowOps, ...sell.ops];
        }
        c.out.summary = `<h3>Flash Single-Asset BTS Collateral${c.tag}</h3>
            <p>Flash-borrowing <strong>${amt(flash, ID.BTS)}</strong> to pledge <strong>${amt(col, ID.BTS)}</strong> and borrow <strong>${amt(borrow, borrowId)}</strong> via ${via},
            then swapping back to BTS (${sell.route}) to repay the flash loan. Net cost from account: <strong>~${amt(net, ID.BTS)}</strong>.${sell.notice}</p>`;
        return [op.flashBorrow(c.account, fund.id, flash), ...borrowOps, ...sell.ops, op.flashRepay(c.account, fund.id, flash, fee)];
    }

    // Pledge held BTWTY.BTC directly.
    function btcCollateral(c) {
        const { offer, borrowId } = c;
        const btsBal = c.bal(ID.BTS);
        const btcBal = c.bal(ID.BTC);
        if (!collateralRatio(offer, ID.BTC)) {
            return fail(c, `Credit offer ${offer.id} does not accept ${label(ID.BTC)} as collateral.`, diag(false, offer,
                `-- ${label(borrowId)}`, "BTC not accepted", "--", `Offer does not accept ${label(ID.BTC)}`, amt(btcBal, ID.BTC),
                "Incompatible collateral", `Credit offer ${offer.id} does not accept ${label(ID.BTC)} as collateral. Choose another strategy.`));
        }
        const [byBtc] = offerMaxBorrow(offer, ID.BTC, btcBal, c.cap);
        const unit = 10n ** BigInt(FC.asset(borrowId).precision);
        const maxBorrow = (bigMin(bigMin(big(offer.current_balance), c.cap), byBtc) / unit) * unit;
        const minBorrow = ceilDiv(big(offer.min_deal_amount), unit) * unit;
        if (maxBorrow < minBorrow) {
            return fail(c, `Held ${label(ID.BTC)} can't cover the collateral for the minimum deal of ${amt(minBorrow, borrowId)}.`, diag(false, offer,
                amt(minBorrow, borrowId), "Insufficient BTC", "0.00 BTS (Direct)", "Direct BTC collateral", amt(btcBal, ID.BTC), "Insufficient collateral",
                `Held ${amt(btcBal, ID.BTC)} can't cover the minimum deal of ${amt(minBorrow, borrowId)}. Deposit more ${label(ID.BTC)} or use Single-Asset BTS with a flash loan.`));
        }
        if (btsBal < BTS_FEE_RESERVE) {
            return fail(c, `Not enough BTS for transaction fees. Needed: ${amt(BTS_FEE_RESERVE, ID.BTS)}.`, diag(false, offer,
                amt(maxBorrow, borrowId), "Fee reserve needed", "0.00 BTS (Direct)", "Direct BTC collateral", amt(btsBal, ID.BTS),
                `Need ${amt(BTS_FEE_RESERVE, ID.BTS)} fee buffer`, `Not enough BTS for transaction fees. Keep at least ${amt(BTS_FEE_RESERVE, ID.BTS)}.`,
                "--", "--", amt(BTS_FEE_RESERVE, ID.BTS)));
        }
        const col = collateralFor(offer, ID.BTC, maxBorrow);
        const sell = sellForBts(c, maxBorrow);
        c.out.summary = `<h3>Single-Asset BTC Collateral${c.tag}</h3>
            <p>Pledging <strong>${amt(col, ID.BTC)}</strong> from held balance to borrow <strong>${amt(maxBorrow, borrowId)}</strong> via offer ${offer.id},
            then swapping it to <strong>~${amt(sell.bts, ID.BTS)}</strong> (${sell.route}).${sell.notice}</p>`;
        c.out.diag = diag(true, offer,
            amt(maxBorrow, borrowId), amt(col, ID.BTC), "0.00 BTS (Direct Held)", `Direct ${label(ID.BTC)} collateral from wallet`,
            `${amt(btsBal, ID.BTS)} / ${amt(btcBal, ID.BTC)}`, "Surplus collateral available",
            "Single-asset BTC collateral is fully solvent and funded from held balance.",
            `+${amt(sell.bts, ID.BTS)}`, sell.route, "0.00 BTS (Pure Gain)");
        return [op.creditBorrow(c.account, offer, maxBorrow, col, ID.BTC), ...sell.ops];
    }

    /*
     * market: { offers: {[assetId]: offer}, offerChain: {[assetId]: [offer]}, pools: {[poolId]: pool}, lpSupply: {[lpId]: BigInt}, funds }
     * input:  { account, balances, mode, lpId, borrowAsset ("USDT" | "USDC" | "EUR"; or leverageUsdc), forceFlash, bootstrap, buyPair,
     *           requestedBorrow (BigInt, in the borrowed asset's units), now (Date, optional: checks offer auto-disable) }
     */
    function simulate(market, input) {
        // borrowAsset: "USDT" | "USDC" | "EUR" (leverageUsdc is the older USDC switch)
        const borrowId = BORROW[input.borrowAsset] || (input.leverageUsdc ? ID.USDC : ID.USDT);
        if (!market.offers[borrowId]) {
            return { badge: "Offer unavailable", ops: null, summary: "", diag: null, error: `Credit offer ${(FC.OFFER_ORDER[borrowId] || ["?"])[0]} could not be read.` };
        }
        const bal = (id) => big(input.balances[id]);
        const c = {
            m: market,
            account: input.account,
            bal,
            borrowId,
            offer: market.offers[borrowId],
            offers: [market.offers[borrowId]],
            usdc: borrowId === ID.USDC,
            tag: TAGS[borrowId],
            forceFlash: !!input.forceFlash,
            buyPair: !!input.buyPair,
            cap: input.requestedBorrow,
            out: { summary: "", diag: null, error: null }
        };
        const colId = collateralOf(input);
        const lp = LP[colId];
        // Only BTS collateral spills over to later offers; the other strategies use the priority offer alone
        if (colId === ID.BTS && market.offerChain && market.offerChain[borrowId]) c.offers = market.offerChain[borrowId];
        const rolling = lp && bal(colId) > 0n && !input.bootstrap;

        // Cap the target at what held collateral can carry (minted or flash-borrowed collateral is sized by the strategy)
        const held = colId === ID.BTS ? !c.forceFlash : (!lp || rolling);
        if (held) {
            const [colMax] = offersMaxBorrow(c.offers, colId, bal(colId), c.cap);
            if (colMax > 0n && c.cap > colMax) c.cap = colMax;
        }

        let badge;
        let ops;
        if (lp) {
            badge = `${lp.name}: ${rolling ? "Collateral Roll" : "LP Bootstrap"}`;
            ops = rolling ? lpRoll(c, colId) : lpBootstrap(c, colId);
        } else if (colId === ID.BTS) {
            badge = "Single-Asset BTS Collateral";
            ops = btsCollateral(c);
        } else {
            badge = "Single-Asset BTC Collateral";
            ops = btcCollateral(c);
        }

        if (ops && ops.length && c.usdc) {
            const health = usdcUsdtSpot(market.pools[POOL.USDC_USDT]);
            if (health && Math.abs(health.spreadPct) > 0.5) {
                c.out.summary += `<div class="remedy-banner remedy-warn">⚠️ <span><strong>Pool 1.19.211 imbalance:</strong> 1 USDC ≈ ${health.spot.toFixed(4)} USDT
                    (${health.spreadPct > 0 ? "-" : "+"}${Math.abs(health.spreadPct).toFixed(2)}% spread). Slippage safeguards are active.</span></div>`;
            }
        }
        const result = Object.assign({ badge: badge + c.tag, ops: ops && ops.length ? ops : null }, c.out);
        // A plan against an offer that can't lend now is shown as a dry run: the chain would reject it
        const inactive = FC.offerInactiveReason(c.offer, input.now || null);
        if (result.ops && inactive) {
            result.dryRun = true;
            result.dryRunReason = `offer ${c.offer.id} is ${inactive}`;
            result.badge = `DRY RUN · ${result.badge}`;
        }
        return result;
    }

    return { BTS_FEE_RESERVE, BUY_SLIPPAGE_BPS, BORROW, LP, MODE_COLLATERAL, LEGACY_MODES, collateralOf, buyWithBts, OBJECTS, marketFrom, prices, usdcUsdtSpot, simulate };
});
