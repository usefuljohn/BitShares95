/*
 * MPA LP Cascade Engine (generic core for the MPA tab: bitEUR, HONEST.USD, HONEST.XAU; configs in engines/mpa.js)
 *
 * Implements the full Margin Mint -> AMM Pool Deposit -> Credit Offer Borrow -> Swap pipeline:
 *   1. Op 67: FlashBorrow BTS (optional SameT flash loan)
 *   2. Op 3:  CallOrderUpdate (locks BTS collateral, mints MPA at chosen CR based on feed price)
 *   3. Op 61: PoolDeposit (deposits minted MPA + paired BTS into target pool to mint LP shares)
 *   4. Op 72: CreditBorrow (pledges minted or held LP shares to borrow USDT from 1.21.542 or USDC from 1.21.533)
 *   5. Op 63: PoolSwap (swaps borrowed USDT -> BTS via 1.19.48, or USDC -> USDT -> BTS via 1.19.211 + 1.19.48)
 *   6. Op 68: FlashRepay (repays SameT flash loan + fee from swap proceeds if flash borrowed)
 *
 * Also supports:
 *   - LP Roll mode: pledges already held LP shares directly without minting (Ops 72 + 63)
 *   - Direct BTS Collateral mode (Ops 72 + 63, or 67+72+63+68)
 *   - Mint + Deposit Partial mode: when credit offer has 0 balance or is awaiting listing
 *
 * UMD module: Browser exposes window.MpaLpCascadeEngine. Node exposes module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = factory(require("./core.js"));
    } else {
        root.MpaLpCascadeEngine = factory(root.FC);
    }
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    if (!FC) throw new Error("MpaLpCascadeEngine requires lib/core.js");
    const { big, ceilDiv, bigMin, bigMax, FEE_RATE_DENOM, selectFlashFund, flashFeeFor, reserves, pairedAmount, dynamicId, op } = FC;

    const ID = {
        BTS: FC.ID.BTS,              // 1.3.0
        USDT: FC.ID.USDT,            // 1.3.5589 (XBTSX.USDT)
        USDC: FC.ID.USDC,            // 1.3.5902 (XBTSX.USDC)
        POOL_BTS_USDT: FC.POOL.BTS_USDT,     // 1.19.48
        POOL_USDC_USDT: FC.POOL.USDC_USDT,   // 1.19.211
        OFFER_USDT: FC.OFFER.USDT,   // 1.21.542
        OFFER_USDC: FC.OFFER.USDC    // 1.21.533
    };

    // Flash funds and their order come from FC (one policy for every tool: see FC.FLASH_FUNDS)
    const FLASH_FUNDS = FC.FLASH_FUNDS;

    const BTS_FEE_RESERVE = 100n * 100000n; // 100 BTS network reserve
    const DEFAULT_SLIPPAGE_BPS = 100n;      // 1.0%

    const flashFundsFrom = FC.flashFundsFrom;

    // Feed price parsing for any BTS-backed MPA
    function feedPrice(bitasset, mpaId) {
        const sp = bitasset && bitasset.current_feed && bitasset.current_feed.settlement_price;
        if (!sp) return null;
        const base = { id: sp.base.asset_id, amount: big(sp.base.amount) };
        const quote = { id: sp.quote.asset_id, amount: big(sp.quote.amount) };
        if (base.amount <= 0n || quote.amount <= 0n) return null;
        if (base.id === mpaId && quote.id === ID.BTS) return { mpa: base.amount, bts: quote.amount };
        if (base.id === ID.BTS && quote.id === mpaId) return { mpa: quote.amount, bts: base.amount };
        return null;
    }

    // BTS per whole MPA unit at feed
    function btsPerMpa(feed, mpaPrec) {
        if (!feed || feed.mpa <= 0n) return 0;
        return (Number(feed.bts) / 1e5) / (Number(feed.mpa) / 10 ** mpaPrec);
    }

    // Collateral ratio (ratio of collateral BTS against debt MPA at feed)
    function ratioOf(collateral, debt, feed) {
        if (!feed || debt <= 0n) return Infinity;
        return Number((collateral * feed.mpa * 1000000n) / (debt * feed.bts)) / 1000000;
    }

    function positionView(collateral, debt, feed, mcr, mpaPrec) {
        const feedPx = btsPerMpa(feed, mpaPrec);
        const callPrice = debt > 0n && mcr > 0 ? (Number(collateral) / 1e5) / ((Number(debt) / 10 ** mpaPrec) * mcr) : null;
        return {
            collateral,
            debt,
            cr: ratioOf(collateral, debt, feed),
            callPrice,
            headroomPct: callPrice && feedPx > 0 ? (callPrice / feedPx - 1) * 100 : null
        };
    }

    /**
     * Creates an engine instance configured for a specific MPA and Liquidity Pool.
     */
    function createEngine(config) {
        const {
            poolId,
            lpId,
            mpaId,
            mpaSymbol,
            mpaShort,
            mpaPrecision,
            lpPrecision,
            defaultCr = 1600,   // 1.60x
            icrBuffer = 50,      // +0.05x buffer above ICR
            maxCr = 5000,        // 5.0x
            tcr = 1650,          // 1.65x
            minDebtUnits = 1000n,// e.g. 0.00001 XAU or 0.1 USD
            impactWarnBps = 300, // 3.0%
            mockLpPerUsdt = null // e.g. 75000000n for XAU2BTS in dry-run if unlisted
        } = config;

        const ASSETS = {
            // BTS, USDT and USDC (and the MPA's fee settings, unless the config pins them) come from FC's
            // registry, which the dashboard refreshes from the chain on each account load
            [ID.BTS]: FC.ASSETS[ID.BTS],
            [ID.USDT]: FC.ASSETS[ID.USDT],
            [ID.USDC]: FC.ASSETS[ID.USDC],
            [mpaId]: {
                symbol: mpaSymbol,
                short: mpaShort || mpaSymbol,
                precision: mpaPrecision,
                digits: Math.min(mpaPrecision, 6),
                get options() {
                    return config.mpaOptions || (FC.ASSETS[mpaId] && FC.ASSETS[mpaId].options) || { flags: 65, market_fee_percent: 0, extensions: { taker_fee_percent: 20 } };
                }
            },
            [lpId]: {
                symbol: config.lpSymbol,
                short: config.lpShort || config.lpSymbol,
                precision: lpPrecision,
                digits: Math.min(lpPrecision, 5),
                options: config.lpOptions || { flags: 1, market_fee_percent: 0 }
            }
        };

        const asset = (id) => ASSETS[id] || FC.asset(id);
        const label = (id) => asset(id).short || asset(id).symbol;
        const fixed = (amount, id, digits = asset(id).digits) => (Number(amount) / 10 ** asset(id).precision).toFixed(digits);
        const amt = (amount, id, digits) => `${fixed(amount, id, digits)} ${label(id)}`;

        // Exact decimal text → smallest units (FC.decimalUnits); `fallback` (smallest units) for anything
        // that isn't a positive amount
        const parseAmount = (text, precision, fallback = 0) => {
            const units = FC.decimalUnits(text, precision);
            return units !== null && units > 0n ? units : BigInt(fallback);
        };

        const OBJECTS = [
            poolId,
            dynamicId(lpId),
            mpaId,
            ID.OFFER_USDT,
            ID.OFFER_USDC,
            ID.POOL_BTS_USDT,
            ID.POOL_USDC_USDT
        ].concat(FLASH_FUNDS.map((f) => f.id));

        function marketFrom(o) {
            const mpaAsset = o[mpaId];
            return {
                pool: o[poolId],
                lpSupply: big((o[dynamicId(lpId)] || {}).current_supply),
                mpaAsset,
                bitasset: mpaAsset ? o[mpaAsset.bitasset_data_id] : null,
                offerUsdt: o[ID.OFFER_USDT],
                offerUsdc: o[ID.OFFER_USDC],
                poolBtsUsdt: o[ID.POOL_BTS_USDT],
                poolUsdcUsdt: o[ID.POOL_USDC_USDT],
                funds: flashFundsFrom(o),
                rawObjects: o
            };
        }

        // Helper: get quote for selling borrowed stablecoin to BTS
        function sellBorrowedForBts(market, borrowAmount, isUsdc, slippageBps = DEFAULT_SLIPPAGE_BPS) {
            const poolBtsUsdt = market.poolBtsUsdt;
            if (!isUsdc) {
                const btsOut = FC.poolSwapOutput(poolBtsUsdt, borrowAmount, ID.USDT, ASSETS);
                const minReceive = (btsOut * (10000n - slippageBps)) / 10000n;
                return {
                    btsOut,
                    minReceive,
                    route: "USDT → BTS (Pool 1.19.48)",
                    ops: [op.poolSwap(null, ID.POOL_BTS_USDT, borrowAmount, ID.USDT, minReceive, ID.BTS)]
                };
            }
            // USDC route: USDC -> USDT in 1.19.211, then USDT -> BTS in 1.19.48
            const usdtOut = FC.poolSwapOutput(market.poolUsdcUsdt, borrowAmount, ID.USDC, ASSETS);
            const minUsdt = (usdtOut * (10000n - slippageBps)) / 10000n;
            const btsOut = FC.poolSwapOutput(poolBtsUsdt, minUsdt, ID.USDT, ASSETS);
            const minBts = (btsOut * (10000n - slippageBps)) / 10000n;
            return {
                btsOut,
                minReceive: minBts,
                route: "USDC → USDT (1.19.211) → BTS (1.19.48)",
                ops: [
                    op.poolSwap(null, ID.POOL_USDC_USDT, borrowAmount, ID.USDC, minUsdt, ID.USDT),
                    op.poolSwap(null, ID.POOL_BTS_USDT, minUsdt, ID.USDT, minBts, ID.BTS)
                ]
            };
        }

        // Check if offer accepts the LP collateral (or mock in dry-run)
        function getOfferCollateralRatio(offer, collateralId) {
            const r = FC.collateralRatio(offer, collateralId);
            if (r) return r;
            if (collateralId === lpId && mockLpPerUsdt) {
                // Mock ~50% LTV ratio for unlisted LP in dry run mode
                return { base: 1000000n, quote: mockLpPerUsdt };
            }
            return null;
        }

        /**
         * Pure Simulation Function.
         */
        function simulate(market, input) {
            // Strategy: "mpa-mint" (mint, deposit, pledge the new LP shares), "lp" (pledge held LP shares) or
            // "direct-bts". "mint" and "roll" are the names from before the rename.
            const mode = ({ mint: "mpa-mint", roll: "lp" })[input.mode] || input.mode || "mpa-mint";
            const out = {
                badge: `${mpaShort} Cascade`,
                isFeasible: false,
                isPartial: false,
                isDryRun: false,
                mode,
                ops: null,
                summary: "",
                diag: null,
                metrics: {},
                position: null,
                split: null,
                error: null,
                remedy: null
            };

            const fail = (error, remedy) => {
                out.error = error;
                out.remedy = remedy || null;
                out.isFeasible = false;
                return out;
            };

            const { pool, lpSupply, mpaAsset, bitasset, offerUsdt, offerUsdc, funds } = market;
            if (!pool) return fail(`Target Liquidity Pool ${poolId} not found on chain.`);
            if (!mpaAsset || !bitasset) return fail(`MPA ${mpaSymbol} chain data missing.`);

            const isUsdc = !!input.useUsdc;
            const offer = isUsdc ? offerUsdc : offerUsdt;
            const borrowAssetId = isUsdc ? ID.USDC : ID.USDT;

            const bal = (id) => big((input.balances || {})[id]);
            const btsBal = bal(ID.BTS);
            const slippageBps = input.slippageBps !== undefined ? big(input.slippageBps) : DEFAULT_SLIPPAGE_BPS;

            // ---- MPA bitasset & feed checks ----
            if (bitasset.settlement_price && big(bitasset.settlement_price.base.amount) > 0n) {
                return fail(`${mpaSymbol} is globally settled: no new debt can be minted.`);
            }
            const feed = feedPrice(bitasset, mpaId);
            if (!feed) return fail(`${mpaSymbol} has no valid price feed.`);

            const lifetime = Number(bitasset.options.feed_lifetime_sec || 14400) * 1000;
            if (lifetime && input.now && input.now - FC.parseChainTime(bitasset.current_feed_publication_time) > lifetime) {
                return fail(`${mpaSymbol}'s price feed expired (published ${bitasset.current_feed_publication_time} UTC).`,
                    "Chain refuses new debt until feed is republished.");
            }

            const mcr = Number(bitasset.current_feed.maintenance_collateral_ratio) / 1000;
            const icrMilli = Number(bitasset.current_feed.initial_collateral_ratio
                || (bitasset.options.extensions || {}).initial_collateral_ratio
                || bitasset.current_feed.maintenance_collateral_ratio);
            const minCr = icrMilli + icrBuffer;
            const crMilli = input.cr === undefined || input.cr === null ? defaultCr : Math.round(Number(input.cr));

            if (!Number.isFinite(crMilli) || crMilli < minCr || crMilli > maxCr) {
                return fail(`Collateral ratio ${(crMilli / 1000).toFixed(2)}x is outside ${(minCr / 1000).toFixed(2)}x–${(maxCr / 1000).toFixed(2)}x.`);
            }
            const cr = BigInt(crMilli);

            // =====================================================================
            // MODE 1: MINT CASCADE (From BTS -> Mint MPA -> Deposit Pool -> Borrow -> Swap)
            // =====================================================================
            if (mode === "mpa-mint") {
                let budget = input.budget !== undefined && input.budget !== null ? big(input.budget) : 0n;

                // Auto-solve budget if requestedBorrow is provided and budget is zero
                const colRatio = offer ? getOfferCollateralRatio(offer, lpId) : null;
                if (budget <= 0n && input.requestedBorrow && offer && colRatio) {
                    const [pMpa, pBts] = reserves(pool, mpaId);
                    if (pMpa > 0n && pBts > 0n && lpSupply > 0n) {
                        const borrowReq = big(input.requestedBorrow);
                        const reqLp = ceilDiv(borrowReq * colRatio.quote, colRatio.base);
                        const targetLp = ceilDiv(reqLp * 1002n, 1000n);
                        const debtNeeded = ceilDiv(targetLp * pMpa, lpSupply);
                        const depBtsNeeded = pairedAmount(pool, debtNeeded, mpaId);
                        const colNeeded = ceilDiv(debtNeeded * feed.bts * cr, feed.mpa * 1000n);
                        budget = colNeeded + depBtsNeeded;
                    }
                }

                if (budget <= 0n) return fail("Enter BTS amount to commit or borrow amount.");

                const spendable = btsBal > BTS_FEE_RESERVE ? btsBal - BTS_FEE_RESERVE : 0n;
                const forceFlash = !!input.forceFlash;

                if (!forceFlash && budget > spendable) {
                    return fail(`Committing ${amt(budget, ID.BTS)} exceeds spendable balance of ${amt(spendable, ID.BTS)} (100 BTS network reserve).`,
                        "Enable Flash Loan as Collateral or lower commit budget.");
                }

                // Solve split: C + depBts = budget
                const [poolMpa, poolBts] = reserves(pool, mpaId);
                if (poolMpa <= 0n || poolBts <= 0n || lpSupply <= 0n) return fail(`Pool ${poolId} has 0 liquidity.`);

                const kC = poolMpa * feed.bts * cr;
                const kD = poolBts * feed.mpa * 1000n;
                const collateral = (budget * kC) / (kC + kD);
                const debt = (collateral * feed.mpa * 1000n) / (feed.bts * cr);
                const depBts = pairedAmount(pool, debt, mpaId);

                if (debt < minDebtUnits) {
                    return fail(`Commit budget ${amt(budget, ID.BTS)} only mints ${amt(debt, mpaId)}, below minimum ${amt(minDebtUnits, mpaId)}.`,
                        "Commit more BTS.");
                }

                // Check price impact on target pool
                const spotRate = (Number(poolBts) / 1e5) / (Number(poolMpa) / 10 ** mpaPrecision);
                const impactBps = Number((debt * 10000n) / (poolMpa + debt));

                if (impactBps > impactWarnBps) {
                    out.warning = `High target pool price impact: ${(impactBps / 100).toFixed(2)}% (threshold ${(impactWarnBps / 100).toFixed(2)}%). Consider smaller trade size.`;
                }

                // Minted LP shares (precision safe)
                const rawMinted = FC.bigMin((debt * lpSupply) / poolMpa, (depBts * lpSupply) / poolBts);
                const mintedLp = (rawMinted * 999n) / 1000n; // 0.1% round down

                // Margin position view
                const prevCol = input.callOrder ? big(input.callOrder.collateral) : 0n;
                const prevDebt = input.callOrder ? big(input.callOrder.debt) : 0n;
                const before = prevDebt > 0n ? positionView(prevCol, prevDebt, feed, mcr, mpaPrecision) : null;
                const after = positionView(prevCol + collateral, prevDebt + debt, feed, mcr, mpaPrecision);

                out.position = {
                    before, after,
                    feedBtsPerMpa: btsPerMpa(feed, mpaPrecision),
                    poolBtsPerMpa: spotRate,
                    icr: icrMilli / 1000,
                    mcr,
                    tcr: tcr / 1000,
                    impactBps
                };
                // The chain checks the whole position against the initial ratio when debt grows
                if (after.cr * 1000 < minCr) {
                    return fail(`Your existing ${mpaSymbol} position (${before.cr.toFixed(3)}x) would leave the combined position at ${after.cr.toFixed(3)}x, under ${(minCr / 1000).toFixed(2)}x.`,
                        "Raise the collateral ratio, or add collateral to the existing position first.");
                }

                out.split = { budget, collateral, debt, depBts, mintedLp, borrow: 0n, btsBack: 0n };

                // Build Op 3 (CallOrderUpdate) and Op 61 (PoolDeposit)
                const mintOps = [
                    op.callOrderUpdate(input.account, collateral, ID.BTS, debt, mpaId, tcr),
                    op.poolDeposit(input.account, pool, { [ID.BTS]: depBts, [mpaId]: debt })
                ];

                // Check credit offer for borrowing against the minted LP shares
                const isOfferListed = !!(offer && FC.collateralRatio(offer, lpId));
                const isOfferActive = offer && offer.enabled && big(offer.current_balance) > 0n;

                if (!offer || !colRatio || (!isOfferActive && !input.allowInactive)) {
                    // Partial mode: Mint MPA + Deposit LP only
                    out.isPartial = true;
                    out.isFeasible = true;
                    out.badge = `${mpaShort} Mint + LP Deposit`;
                    out.ops = mintOps;
                    out.summary = `<h3>${mpaShort} Mint &amp; LP Deposit</h3>
                        <p>Locking <strong>${amt(collateral, ID.BTS)}</strong> to mint <strong>${amt(debt, mpaId)}</strong> at ${(crMilli / 1000).toFixed(2)}x against ${mpaShort}'s price feed,<br>
                        then depositing it with <strong>${amt(depBts, ID.BTS)}</strong> into Pool <code>${poolId}</code> to mint <strong>~${amt(mintedLp, lpId)}</strong> shares.</p>
                        ${!isOfferListed ? `<p class="remedy-banner remedy-warn">⚠️ Offer ${offer ? offer.id : "1.21.542"} does not list ${label(lpId)} as collateral yet. Borrow step omitted.</p>` : ""}`;
                    return out;
                }

                // Offer borrowing calculation
                const offerBal = big(offer.current_balance);
                const minDeal = big(offer.min_deal_amount);
                const [maxBorrowFromLp] = FC.offerMaxBorrow({ acceptable_collateral: [[lpId, { base: { amount: colRatio.base.toString() }, quote: { amount: colRatio.quote.toString() } }]], current_balance: offer.current_balance }, lpId, mintedLp, input.requestedBorrow ? big(input.requestedBorrow) : null);

                if (maxBorrowFromLp < minDeal) {
                    out.isPartial = true;
                    out.isFeasible = true;
                    out.badge = `${mpaShort} Mint + LP Deposit`;
                    out.ops = mintOps;
                    out.summary = `<h3>${mpaShort} Mint &amp; LP Deposit</h3>
                        <p>Minted <strong>${amt(mintedLp, lpId)}</strong> only backs ${amt(maxBorrowFromLp, borrowAssetId)}, below minimum deal of ${amt(minDeal, borrowAssetId)} in offer <code>${offer.id}</code>. Commit more BTS to unlock borrowing.</p>`;
                    return out;
                }

                const borrowAmount = maxBorrowFromLp;
                const reqCollateral = ceilDiv(borrowAmount * colRatio.quote, colRatio.base);
                const sellResult = sellBorrowedForBts(market, borrowAmount, isUsdc, slippageBps);

                // Solvency and Flash Loan configuration
                let flashAmount = 0n;
                let flashFee = 0n;
                let selectedFund = null;

                if (forceFlash) {
                    flashAmount = budget;
                    selectedFund = input.preferredFundId ? funds.find((f) => f.id === input.preferredFundId && big(f.cap) >= flashAmount) : null;
                    if (!selectedFund) selectedFund = selectFlashFund(funds, flashAmount);
                    if (!selectedFund) {
                        return fail(`No SameT flash loan fund has capacity to lend ${amt(flashAmount, ID.BTS)}.`, "Reduce budget.");
                    }
                    flashFee = flashFeeFor(flashAmount, selectedFund.fee_rate);
                }

                const totalRepay = flashAmount + flashFee;
                const btsProceeds = sellResult.btsOut;
                const netDeficit = totalRepay > btsProceeds ? totalRepay - btsProceeds : 0n;
                const netSurplus = btsProceeds > totalRepay ? btsProceeds - totalRepay : 0n;
                const totalWalletNeeded = forceFlash ? netDeficit + BTS_FEE_RESERVE : budget + BTS_FEE_RESERVE;

                out.metrics = {
                    borrowAmount,
                    borrowAssetId,
                    collateralAmount: reqCollateral,
                    collateralAssetId: lpId,
                    flashAmount,
                    flashFee,
                    totalRepay,
                    btsProceeds,
                    minReceive: sellResult.minReceive,
                    netDeficit,
                    netSurplus,
                    totalWalletNeeded,
                    btsBalance: btsBal,
                    surplus: btsBal - totalWalletNeeded,
                    fundId: selectedFund ? selectedFund.id : null,
                    fundLabel: selectedFund ? selectedFund.label : null
                };

                if (btsBal < totalWalletNeeded) {
                    const shortfall = totalWalletNeeded - btsBal;
                    return fail(`Wallet holds ${amt(btsBal, ID.BTS)}, but needs ${amt(totalWalletNeeded, ID.BTS)} (short by ${amt(shortfall, ID.BTS)}).`,
                        `Deposit at least ${amt(shortfall, ID.BTS)} or decrease budget.`);
                }

                out.isFeasible = true;
                out.isDryRun = !isOfferListed || !offer.enabled;
                out.badge = out.isDryRun ? `${mpaShort} Cascade (Dry-Run)` : `${mpaShort} Cascade Solvent`;

                out.split.borrow = borrowAmount;
                out.split.btsBack = btsProceeds;

                const borrowOp = op.creditBorrow(input.account, offer, borrowAmount, reqCollateral, lpId);
                const swapOps = sellResult.ops.map((o) => {
                    o[1].account = input.account;
                    return o;
                });

                if (forceFlash) {
                    out.ops = [
                        op.flashBorrow(input.account, selectedFund.id, flashAmount),
                        ...mintOps,
                        borrowOp,
                        ...swapOps,
                        op.flashRepay(input.account, selectedFund.id, flashAmount, flashFee)
                    ];
                } else {
                    out.ops = [
                        ...mintOps,
                        borrowOp,
                        ...swapOps
                    ];
                }

                out.summary = `<h3>${mpaShort} Leverage Cascade</h3>
                    <p>${forceFlash ? `1. Flash-borrow <strong>${amt(flashAmount, ID.BTS)}</strong> from SameT Fund <code>${selectedFund.id}</code>.<br>2.` : "1."}
                    Lock <strong>${amt(collateral, ID.BTS)}</strong> to mint <strong>${amt(debt, mpaId)}</strong> at ${(crMilli / 1000).toFixed(2)}x.<br>
                    ${forceFlash ? "3." : "2."} Deposit it with <strong>${amt(depBts, ID.BTS)}</strong> into Pool <code>${poolId}</code> to mint <strong>~${amt(mintedLp, lpId)}</strong>.<br>
                    ${forceFlash ? "4." : "3."} Pledge <strong>${amt(reqCollateral, lpId)}</strong> to borrow <strong>${amt(borrowAmount, borrowAssetId)}</strong> from Offer <code>${offer.id}</code>.<br>
                    ${forceFlash ? "5." : "4."} Swap ${label(borrowAssetId)} → BTS (${sellResult.route}) to receive <strong>~${amt(btsProceeds, ID.BTS)}</strong>.<br>
                    ${forceFlash ? `6. Repay flash loan in full (<strong>${amt(totalRepay, ID.BTS)}</strong>).<br>` : ""}
                    <strong>Net wallet flow: ${netSurplus > 0n ? `+${amt(netSurplus, ID.BTS)} liquid surplus` : `-${amt(netDeficit, ID.BTS)}`}</strong>.</p>`;

                out.diag = {
                    isFeasible: true,
                    mode: forceFlash ? "Flash Mint Cascade" : "Direct Mint Cascade",
                    borrowFormatted: amt(borrowAmount, borrowAssetId),
                    collateralFormatted: `Mint ${amt(reqCollateral, lpId)}`,
                    flashLoanFormatted: forceFlash ? `${amt(flashAmount, ID.BTS)} (${selectedFund.label})` : "0.00 BTS (Direct)",
                    swapProceedsFormatted: `~${amt(btsProceeds, ID.BTS)}`,
                    netDeficitFormatted: netSurplus > 0n ? `+${amt(netSurplus, ID.BTS)} (Surplus)` : `~${amt(netDeficit, ID.BTS)}`,
                    walletBalanceFormatted: amt(btsBal, ID.BTS),
                    solvencySubtext: `Surplus: +${amt(btsBal - totalWalletNeeded, ID.BTS)}`,
                    remedy: out.isDryRun ? "Simulation valid (awaiting offer listing on-chain)." : "Fully solvent. Ready to sign."
                };

                return out;
            }

            // =====================================================================
            // MODE 2: LP ROLL (Using held LP shares)
            // =====================================================================
            if (mode === "lp") {
                const heldLp = bal(lpId);
                const colRatio = offer ? getOfferCollateralRatio(offer, lpId) : null;
                if (!colRatio) return fail(`Offer ${offer ? offer.id : ""} does not accept ${label(lpId)} as collateral.`);

                const minDeal = big(offer.min_deal_amount);
                const [maxBorrowFromHeld] = FC.offerMaxBorrow({ acceptable_collateral: [[lpId, { base: { amount: colRatio.base.toString() }, quote: { amount: colRatio.quote.toString() } }]], current_balance: offer.current_balance }, lpId, heldLp, input.requestedBorrow ? big(input.requestedBorrow) : null);

                if (maxBorrowFromHeld < minDeal) {
                    return fail(`Held ${label(lpId)} (${amt(heldLp, lpId)}) only covers ${amt(maxBorrowFromHeld, borrowAssetId)}, below min deal of ${amt(minDeal, borrowAssetId)}.`);
                }

                const borrowAmount = maxBorrowFromHeld;
                const reqCollateral = ceilDiv(borrowAmount * colRatio.quote, colRatio.base);
                const sellResult = sellBorrowedForBts(market, borrowAmount, isUsdc, slippageBps);

                if (btsBal < BTS_FEE_RESERVE) {
                    return fail(`Wallet needs at least ${amt(BTS_FEE_RESERVE, ID.BTS)} network fee reserve.`);
                }

                out.mode = "lp-roll";
                out.isFeasible = true;
                out.isDryRun = !FC.collateralRatio(offer, lpId) || !offer.enabled;
                out.badge = out.isDryRun ? `${label(lpId)} Roll (Dry-Run)` : `${label(lpId)} Roll Solvent`;

                const borrowOp = op.creditBorrow(input.account, offer, borrowAmount, reqCollateral, lpId);
                const swapOps = sellResult.ops.map((o) => {
                    o[1].account = input.account;
                    return o;
                });

                out.ops = [borrowOp, ...swapOps];
                out.metrics = {
                    borrowAmount,
                    borrowAssetId,
                    collateralAmount: reqCollateral,
                    collateralAssetId: lpId,
                    swapProceeds: sellResult.btsOut,
                    minReceive: sellResult.minReceive,
                    netDeficit: 0n,
                    btsBalance: btsBal,
                    surplus: btsBal - BTS_FEE_RESERVE
                };

                out.summary = `<h3>${label(lpId)} Collateral Roll</h3>
                    <p>Using held <strong>${amt(reqCollateral, lpId)}</strong> to borrow <strong>${amt(borrowAmount, borrowAssetId)}</strong> from offer <code>${offer.id}</code>,<br>
                    then swapping to receive <strong>~${amt(sellResult.btsOut, ID.BTS)}</strong> (${sellResult.route}) to increase liquid balance.</p>`;

                out.diag = {
                    isFeasible: true,
                    mode: "LP Roll",
                    borrowFormatted: amt(borrowAmount, borrowAssetId),
                    collateralFormatted: amt(reqCollateral, lpId),
                    flashLoanFormatted: "0.00 BTS (Direct Roll)",
                    swapProceedsFormatted: `~${amt(sellResult.btsOut, ID.BTS)}`,
                    netDeficitFormatted: "0.00 BTS (Pure Gain)",
                    walletBalanceFormatted: amt(btsBal, ID.BTS),
                    solvencySubtext: "Solvent",
                    remedy: "Collateral roll is fully solvent. Ready to sign."
                };

                return out;
            }

            // =====================================================================
            // MODE 3: DIRECT BTS COLLATERAL
            // =====================================================================
            if (mode === "direct-bts") {
                const colRatio = offer ? FC.collateralRatio(offer, ID.BTS) : null;
                if (!colRatio) return fail(`Offer ${offer ? offer.id : ""} does not accept BTS as collateral.`);

                const offerBal = big(offer.current_balance);
                const minDeal = big(offer.min_deal_amount);
                const spendableBts = btsBal > BTS_FEE_RESERVE ? btsBal - BTS_FEE_RESERVE : 0n;
                const [maxBorrowFromBts] = FC.offerMaxBorrow(offer, ID.BTS, spendableBts, input.requestedBorrow ? big(input.requestedBorrow) : null);

                if (maxBorrowFromBts < minDeal) {
                    return fail(`Spendable BTS (${amt(spendableBts, ID.BTS)}) only covers ${amt(maxBorrowFromBts, borrowAssetId)}, below min deal of ${amt(minDeal, borrowAssetId)}.`);
                }

                const borrowAmount = maxBorrowFromBts;
                const reqCollateral = ceilDiv(borrowAmount * colRatio.quote, colRatio.base);
                const sellResult = sellBorrowedForBts(market, borrowAmount, isUsdc, slippageBps);

                if (btsBal < reqCollateral + BTS_FEE_RESERVE) {
                    return fail(`Wallet holds ${amt(btsBal, ID.BTS)}, needs at least ${amt(reqCollateral + BTS_FEE_RESERVE, ID.BTS)}.`);
                }

                out.mode = "direct-bts";
                out.isFeasible = true;
                out.badge = "Direct BTS Solvent";

                const borrowOp = op.creditBorrow(input.account, offer, borrowAmount, reqCollateral, ID.BTS);
                const swapOps = sellResult.ops.map((o) => {
                    o[1].account = input.account;
                    return o;
                });

                out.ops = [borrowOp, ...swapOps];
                const netDeficit = reqCollateral > sellResult.btsOut ? reqCollateral - sellResult.btsOut : 0n;
                const netSurplus = sellResult.btsOut > reqCollateral ? sellResult.btsOut - reqCollateral : 0n;

                out.metrics = {
                    borrowAmount,
                    borrowAssetId,
                    collateralAmount: reqCollateral,
                    collateralAssetId: ID.BTS,
                    swapProceeds: sellResult.btsOut,
                    minReceive: sellResult.minReceive,
                    netDeficit,
                    netSurplus,
                    btsBalance: btsBal,
                    surplus: btsBal - (reqCollateral + BTS_FEE_RESERVE)
                };

                out.summary = `<h3>Direct BTS Collateral</h3>
                    <p>Pledging <strong>${amt(reqCollateral, ID.BTS)}</strong> to borrow <strong>${amt(borrowAmount, borrowAssetId)}</strong> from offer <code>${offer.id}</code>,<br>
                    then swapping to receive <strong>~${amt(sellResult.btsOut, ID.BTS)}</strong> (${sellResult.route}).<br>
                    <strong>Net wallet flow: ${netSurplus > 0n ? `+${amt(netSurplus, ID.BTS)} liquid surplus` : `-${amt(netDeficit, ID.BTS)}`}</strong>.</p>`;

                out.diag = {
                    isFeasible: true,
                    mode: "Direct BTS",
                    borrowFormatted: amt(borrowAmount, borrowAssetId),
                    collateralFormatted: amt(reqCollateral, ID.BTS),
                    flashLoanFormatted: "0.00 BTS (Direct)",
                    swapProceedsFormatted: `~${amt(sellResult.btsOut, ID.BTS)}`,
                    netDeficitFormatted: netSurplus > 0n ? `+${amt(netSurplus, ID.BTS)} (Surplus)` : `~${amt(netDeficit, ID.BTS)}`,
                    walletBalanceFormatted: amt(btsBal, ID.BTS),
                    solvencySubtext: "Solvent",
                    remedy: "Direct BTS borrow is solvent. Ready to sign."
                };

                return out;
            }

            return fail(`Unknown cascade mode: ${mode}`);
        }

        return {
            ID,
            poolId,
            lpId,
            mpaId,
            ASSETS,
            OBJECTS,
            createEngine,
            asset,
            label,
            fixed,
            amt,
            parseAmount,
            feedPrice,
            btsPerMpa,
            ratioOf,
            positionView,
            marketFrom,
            sellBorrowedForBts,
            getOfferCollateralRatio,
            simulate
        };
    }

    return {
        ID,
        FLASH_FUNDS,
        BTS_FEE_RESERVE,
        DEFAULT_SLIPPAGE_BPS,
        createEngine,
        feedPrice,
        btsPerMpa,
        ratioOf,
        positionView,
        flashFundsFrom
    };
});
