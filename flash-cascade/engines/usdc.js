/*
 * USDCascade engine: borrow XBTSX.USDT from a credit offer and swap it for XBTSX.USDC, in one
 * transaction:
 *
 *   1. credit_offer_accept     (op 72) borrow USDT from offer 1.21.542 against the chosen collateral
 *   2. liquidity_pool_exchange (op 63) sell that USDT into pool 1.19.211 (or a custom pool that
 *                                      trades USDT) for USDC, floored by the slippage limit
 *
 * The swap quote follows the chain's own order: the input asset's market fee, the constant-product
 * step on the pool's virtual value (rounded in the pool's favour), the pool taker fee, then the
 * output asset's market fee. Op builders and the registry come from FlashCascade's lib/core.js.
 *
 * buildBundle(...) is pure: { valid, errors, warnings, operations, diagnostics }.
 *
 * Browser: exposes window.UsdcEngine (alias USDCCascadeEngine) (after lib/core.js). Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = factory(require("../lib/core.js"));
    } else {
        root.UsdcEngine = root.USDCCascadeEngine = factory(root.FC); // USDCCascadeEngine: pre-rename alias
    }
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { big, ceilDiv, bigMin, bigMax, op, FEE_RATE_DENOM } = FC;

    const ID = Object.assign({}, FC.ID, { LP_USDC_USDT: "1.3.6188" }); // XBTSX.USDTUSDCLP, share asset of pool 1.19.211

    const DEFAULT_OFFER_ID = FC.OFFER.USDT;    // 1.21.542, 60-day XBTSX.USDT offer
    const DEFAULT_POOL_ID = FC.POOL.USDC_USDT; // 1.19.211, XBTSX.USDT / XBTSX.USDC

    const DEFAULT_SLIPPAGE_PERMILLE = 10n;   // 1.0%
    const BTS_FEE_RESERVE = 100n * 100000n;  // 100 BTS left for network fees, as FlashCascade does
    const PERCENT_100 = 10000n;              // GRAPHENE_100_PERCENT

    // Chain asset objects seen on the page (symbol, precision, market fee options); FC's registry otherwise
    const known = {};
    function registerAsset(obj) {
        if (!obj || !obj.id) return;
        const reg = FC.ASSETS[obj.id];
        known[obj.id] = Object.assign({}, obj, {
            short: reg ? reg.short : undefined,
            digits: reg ? reg.digits : Math.min(obj.precision, 6)
        });
    }
    const asset = (id) => known[id] || FC.asset(id);
    const label = (id) => asset(id).short || asset(id).symbol;
    const fixed = (amount, id, digits = asset(id).digits) => (Number(amount) / 10 ** asset(id).precision).toFixed(digits);
    const amt = (amount, id, digits) => `${fixed(amount, id, digits)} ${label(id)}`;

    // Exact decimal text → smallest units (no float rounding: "0.29" is 290000, not 289999); 0n for
    // anything that isn't a positive amount
    function parseAmount(text, precision) {
        const units = FC.decimalUnits(text, precision);
        return units !== null && units > 0n ? units : 0n;
    }

    // ---------- credit offer ----------
    const collateralRatio = FC.collateralRatio; // { base: debt units, quote: collateral units } or null

    // Collateral the chain requires: collateral * base / quote (floored) must reach the borrow amount
    function calculateCollateral(offer, collateralId, borrowAmount) {
        const r = collateralRatio(offer, collateralId);
        if (!r || r.base <= 0n || borrowAmount <= 0n) return 0n;
        return ceilDiv(borrowAmount * r.quote, r.base);
    }

    function maxAffordableBorrow(offer, collateralId, availableCollateral) {
        const r = collateralRatio(offer, collateralId);
        if (!r || r.quote <= 0n || availableCollateral <= 0n) return 0n;
        return (availableCollateral * r.base) / r.quote;
    }

    const creditFeeFor = (offer, amount) => ceilDiv(amount * big(offer.fee_rate), FEE_RATE_DENOM);

    // ---------- pool ----------
    const marketFee = (assetObj, amount, isMaker) => FC.PoolMath.marketFee(assetObj, amount, isMaker);
    const poolHas = (pool, assetId) => FC.PoolMath.poolHas(pool, assetId);
    const otherAsset = (pool, assetId) => FC.PoolMath.otherAsset(pool, assetId);

    /**
     * Quote selling `amountIn` of `assetInId` into `pool`. assets: chain asset objects by id (for
     * market fees; without them the quote leaves market fees out). Returns BigInt amounts.
     */
    function calculatePoolSwap(pool, amountIn, assetInId, slippagePermille = DEFAULT_SLIPPAGE_PERMILLE, assets = known) {
        const res = FC.PoolMath.calculatePoolSwap(pool, amountIn, assetInId, slippagePermille, assets);
        const outId = otherAsset(pool, assetInId);
        const effectiveRate = (amountIn > 0n && res.expectedOut > 0n && outId && asset(outId) && asset(assetInId))
            ? (Number(res.expectedOut) / 10 ** asset(outId).precision) / (Number(amountIn) / 10 ** asset(assetInId).precision)
            : 0;
        return {
            ...res,
            effectiveRate
        };
    }

    // ---------- bundle ----------
    const buildCreditBorrowOp = (borrower, offer, borrowAmount, collateralAmount, collateralId) =>
        op.creditBorrow(borrower, offer, borrowAmount, collateralAmount, collateralId);
    const buildPoolSwapOp = (account, poolId, sell, sellAsset, minReceive, receiveAsset) =>
        op.poolSwap(account, poolId, sell, sellAsset, minReceive, receiveAsset);

    /**
     * options: { slippagePermille (BigInt, default 10), balances ({ assetId: amount }),
     *            assets ({ assetId: chain asset object }, for market fees), now (Date, chain time) }
     */
    function buildBundle(account, offer, pool, borrowAmount, collateralId, options = {}) {
        const slippagePermille = big(options.slippagePermille !== undefined ? options.slippagePermille : DEFAULT_SLIPPAGE_PERMILLE);
        const balances = options.balances || {};
        const assets = options.assets || known;
        const accountId = account && typeof account === "object" ? account.id : account;
        borrowAmount = big(borrowAmount);

        const errors = [];
        const warnings = [];
        if (!accountId) errors.push("No valid account provided");
        if (!offer) errors.push("Credit offer object is required");
        if (!pool) errors.push("Liquidity pool object is required");
        if (errors.length) return { valid: false, errors, warnings, operations: [], diagnostics: null };

        const debtAsset = offer.asset_type;
        const receiveAsset = poolHas(pool, debtAsset) ? otherAsset(pool, debtAsset) : null;

        // ---- offer ----
        if (offer.enabled === false) errors.push(`Credit offer ${offer.id} is disabled`);
        if (offer.auto_disable_time && options.now && FC.parseChainTime(offer.auto_disable_time) <= options.now) {
            errors.push(`Credit offer ${offer.id} auto-disabled at ${offer.auto_disable_time} UTC`);
        }
        const borrowers = offer.acceptable_borrowers || [];
        if (borrowers.length) {
            const entry = borrowers.find(([id]) => id === accountId);
            if (!entry) errors.push(`Credit offer ${offer.id} only lends to listed borrowers, and ${accountId} is not one`);
            else if (borrowAmount > big(entry[1])) errors.push(`Credit offer ${offer.id} lends ${accountId} at most ${amt(big(entry[1]), debtAsset)}`);
        }
        const minDeal = big(offer.min_deal_amount);
        if (borrowAmount < minDeal) {
            errors.push(`Borrow amount (${amt(borrowAmount, debtAsset)}) is below minimum deal size of ${amt(minDeal, debtAsset)}`);
        }
        const offerBalance = big(offer.current_balance);
        if (borrowAmount > offerBalance) {
            errors.push(`Borrow amount (${amt(borrowAmount, debtAsset)}) exceeds available offer balance of ${amt(offerBalance, debtAsset)}`);
        }

        // ---- collateral ----
        const reqCollateral = calculateCollateral(offer, collateralId, borrowAmount);
        const accepted = !!collateralRatio(offer, collateralId);
        if (!accepted) errors.push(`Collateral asset ${collateralId} is not accepted by offer ${offer.id}`);
        const userColBal = big(balances[collateralId]);
        if (accepted && userColBal < reqCollateral) {
            errors.push(`Insufficient collateral balance: need ${amt(reqCollateral, collateralId)}, have ${amt(userColBal, collateralId)} (short by ${amt(reqCollateral - userColBal, collateralId)})`);
        }
        const btsLeft = big(balances[FC.ID.BTS]) - (collateralId === FC.ID.BTS ? reqCollateral : 0n);
        if (btsLeft < BTS_FEE_RESERVE) {
            warnings.push(`Only ${amt(bigMax(btsLeft, 0n), FC.ID.BTS)} left for network fees after pledging; 100 BTS is recommended.`);
        }

        // ---- swap ----
        let swap = calculatePoolSwap(null, 0n, debtAsset);
        if (!receiveAsset) {
            errors.push(`Pool ${pool.id} trades ${label(pool.asset_a)} / ${label(pool.asset_b)}, not ${label(debtAsset)}`);
        } else {
            swap = calculatePoolSwap(pool, borrowAmount, debtAsset, slippagePermille, assets);
            if (borrowAmount > 0n && swap.minReceive <= 0n) errors.push(`Pool ${pool.id} has too little liquidity for this swap`);
            if (swap.priceImpactBps > 1000) warnings.push(`High price impact in pool swap: ${(swap.priceImpactBps / 100).toFixed(2)}%`);
        }

        const valid = errors.length === 0;
        const operations = valid ? [
            buildCreditBorrowOp(accountId, offer, borrowAmount, reqCollateral, collateralId),
            buildPoolSwapOp(accountId, pool.id, borrowAmount, debtAsset, swap.minReceive, receiveAsset)
        ] : [];

        return {
            valid, errors, warnings, operations,
            diagnostics: {
                accountId,
                offerId: offer.id,
                poolId: pool.id,
                debtAsset,
                targetReceiveAsset: receiveAsset,
                collateralAsset: collateralId,
                borrowAmount,
                reqCollateral,
                userColBal,
                swap,
                creditFeeRate: Number(offer.fee_rate),
                creditFeeDue: creditFeeFor(offer, borrowAmount),
                durationSeconds: parseInt(offer.max_duration_seconds, 10),
                slippagePermille: Number(slippagePermille)
            }
        };
    }

    return {
        ID,
        DEFAULT_OFFER_ID,
        DEFAULT_POOL_ID,
        DEFAULT_SLIPPAGE_PERMILLE,
        BTS_FEE_RESERVE,
        FEE_RATE_DENOM,
        big, ceilDiv, bigMin, bigMax,
        registerAsset, asset, label, fixed, amt, parseAmount,
        collateralRatio, calculateCollateral, maxAffordableBorrow, creditFeeFor,
        marketFee, poolHas, calculatePoolSwap,
        buildCreditBorrowOp, buildPoolSwapOp, buildBundle
    };
});
