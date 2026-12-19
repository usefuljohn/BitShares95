/*
 * USDCascade panel: borrow USDT against collateral and swap to USDC in pool 1.19.211.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const E = window.UsdcEngine;
    const { ID } = FC;
    const $ = D.scope("usdc");

    const USDT_PREC = 6;
    const state = {
        offer: null,
        pool: null,
        assets: {},
        poolId: E.DEFAULT_POOL_ID,
        collateralId: ID.BTS,
        slippagePermille: E.DEFAULT_SLIPPAGE_PERMILLE,
        borrow: 1500000n,
        gen: null
    };

    const output = D.bundle($("bundle"), {
        appName: "FlashCascade USDC",
        filename: () => `usdc_cascade_${D.session.account.id}_${Date.now()}.json`
    });

    function populateCollateral() {
        if (!state.offer) return;
        const sel = $("select-collateral");
        const entries = state.offer.acceptable_collateral;
        sel.innerHTML = entries.map(([id]) => {
            const have = D.session.account ? ` · have ${E.fixed(D.session.balances[id] || 0n, id)}` : "";
            return `<option value="${D.esc(id)}">${D.esc(E.asset(id).symbol)} (${D.esc(id)})${D.esc(have)}</option>`;
        }).join("");
        if (!entries.some(([id]) => id === state.collateralId)) {
            state.collateralId = entries.length ? entries[0][0] : ID.BTS;
        }
        sel.value = state.collateralId;
    }

    function setBorrow(amt, syncInputs = true) {
        state.borrow = amt;
        if (syncInputs) {
            $("in-borrow").value = E.fixed(amt, ID.USDT, USDT_PREC);
            $("in-borrow-slider").value = E.fixed(amt, ID.USDT, USDT_PREC);
        }
        run();
    }

    function clampBorrow() {
        if (!state.offer) return;
        const min = E.big(state.offer.min_deal_amount);
        const max = E.bigMax(min, E.big(state.offer.current_balance));
        $("in-borrow").min = E.fixed(min, ID.USDT, USDT_PREC);
        $("in-borrow").max = E.fixed(max, ID.USDT, USDT_PREC);
        $("in-borrow-slider").min = E.fixed(min, ID.USDT, USDT_PREC);
        $("in-borrow-slider").max = E.fixed(max, ID.USDT, USDT_PREC);
        $("btn-preset-min").textContent = `Min (${E.fixed(min, ID.USDT)} USDT)`;

        // Preferred: full available balance if not yet set or exceeding available
        const current = E.parseAmount($("in-borrow").value, USDT_PREC);
        if (!current || current > max || current < min) {
            setBorrow(max);
        } else {
            setBorrow(E.bigMin(E.bigMax(state.borrow, min), max), false);
        }
    }

    function renderMarket() {
        if (!state.offer || !state.pool) return;
        const { offer, pool } = state;
        const [resUsdt, resOther] = E.poolHas(pool, offer.asset_type) ? FC.reserves(pool, offer.asset_type) : [0n, 0n];
        const other = pool.asset_a === offer.asset_type ? pool.asset_b : pool.asset_a;
        const rows = [
            [`Offer ${offer.id} available`, E.amt(offer.current_balance, offer.asset_type)],
            ["Terms", `${Math.round(Number(offer.max_duration_seconds) / 86400)} days · ${(Number(offer.fee_rate) / 10000).toFixed(4)}% fee`],
            ["Offer auto-disables", offer.auto_disable_time ? `${offer.auto_disable_time} UTC` : "—"],
            [`Pool ${pool.id}`, E.poolHas(pool, offer.asset_type)
                ? `${E.amt(resUsdt, offer.asset_type)} / ${E.amt(resOther, other)} · ${(Number(pool.taker_fee_percent) / 100).toFixed(2)}% taker fee`
                : `${E.label(pool.asset_a)} / ${E.label(pool.asset_b)}: does not trade ${E.label(offer.asset_type)}`]
        ];
        $("market").innerHTML = rows.map(([k, v]) => `<div class="market-row"><span>${D.esc(k)}</span><strong>${D.esc(v)}</strong></div>`).join("");
    }

    async function run() {
        const { account, balances } = D.session;
        if (!account || !state.offer || !state.pool) return D.showSim($, output, null);

        const bundle = E.buildBundle(account, state.offer, state.pool, state.borrow, state.collateralId, {
            slippagePermille: state.slippagePermille,
            balances,
            assets: state.assets,
            now: await D.chainNow().catch(() => new Date())
        });

        const d = bundle.diagnostics;
        $("hint-borrow").textContent = `Requires ${E.amt(d.reqCollateral, d.collateralAsset)} collateral from the wallet.`;

        let summaryHtml = "";
        if (bundle.valid) {
            const outAsset = d.targetReceiveAsset || ID.USDC;
            const s = d.swap;
            summaryHtml = `
                <h3>USDCascade Execution Plan</h3>
                <p>Borrowing <strong>${E.amt(d.borrowAmount, d.debtAsset)}</strong> from Offer ${d.offerId} (${Math.round(d.durationSeconds / 86400)} days, fee: ${E.amt(d.creditFeeDue, d.debtAsset)}).</p>
                <p>Pledging <strong>${E.amt(d.reqCollateral, d.collateralAsset)}</strong> collateral.</p>
                <p>Swapping into Pool ${d.poolId} for ~<strong>${E.amt(s.expectedOutput, outAsset)}</strong> (guaranteed min: <strong>${E.amt(s.minReceive, outAsset)}</strong> at ${(Number(state.slippagePermille) / 10).toFixed(1)}% slippage limit).</p>
            `;
        }

        const simResult = {
            badge: bundle.valid ? "Ready to Sign" : "Invalid Configuration",
            ops: bundle.valid ? bundle.operations : null,
            summary: summaryHtml,
            error: bundle.errors.length ? bundle.errors.join("<br>") : null
        };

        D.showSim($, output, simResult);
    }

    async function update() {
        const gen = D.session.gen;
        const offerId = E.DEFAULT_OFFER_ID;
        const poolId = state.poolId;

        const objs = await D.objects([offerId, poolId]);
        if (gen !== D.session.gen) return;

        state.offer = objs[offerId];
        state.pool = objs[poolId];
        if (!state.offer || !state.pool) throw new Error("Could not load credit offer or liquidity pool");

        const assetIds = [...new Set([
            state.offer.asset_type,
            state.pool.asset_a,
            state.pool.asset_b,
            ...state.offer.acceptable_collateral.map(([id]) => id)
        ])];

        const assetObjs = await D.objects(assetIds);
        if (gen !== D.session.gen) return;

        assetIds.forEach((id) => {
            if (assetObjs[id]) E.registerAsset(assetObjs[id]);
        });
        state.assets = assetObjs;
        state.gen = gen;

        populateCollateral();
        clampBorrow();
        renderMarket();

        const balanceList = [...new Set([state.collateralId, ID.BTS, ID.USDT, ID.USDC])];
        D.renderBalances($, balanceList);
        run();
    }

    // ---------- controls ----------
    $("in-borrow").addEventListener("input", (e) => {
        const amt = E.parseAmount(e.target.value, USDT_PREC);
        $("in-borrow-slider").value = e.target.value;
        setBorrow(amt, false);
    });

    $("in-borrow-slider").addEventListener("input", (e) => {
        const amt = E.parseAmount(e.target.value, USDT_PREC);
        $("in-borrow").value = e.target.value;
        setBorrow(amt, false);
    });

    $("select-collateral").addEventListener("change", (e) => {
        state.collateralId = e.target.value;
        const balanceList = [...new Set([state.collateralId, ID.BTS, ID.USDT, ID.USDC])];
        D.renderBalances($, balanceList);
        run();
    });

    $("select-slippage").addEventListener("change", (e) => {
        state.slippagePermille = BigInt(e.target.value);
        run();
    });

    // Preset Buttons
    $("btn-preset-min").addEventListener("click", () => {
        if (!state.offer) return;
        setBorrow(E.big(state.offer.min_deal_amount));
    });

    const setRatioBorrow = (ratio) => {
        if (!state.offer) return;
        const min = E.big(state.offer.min_deal_amount);
        const max = E.big(state.offer.current_balance);
        const target = min + ((max - min) * BigInt(ratio)) / 100n;
        setBorrow(E.bigMin(E.bigMax(target, min), max));
    };

    $("btn-preset-25").addEventListener("click", () => setRatioBorrow(25));
    $("btn-preset-50").addEventListener("click", () => setRatioBorrow(50));
    $("btn-preset-75").addEventListener("click", () => setRatioBorrow(75));
    $("btn-preset-max").addEventListener("click", () => {
        if (!state.offer) return;
        setBorrow(E.big(state.offer.current_balance));
    });

    $("btn-preset-affordable").addEventListener("click", () => {
        if (!state.offer || !D.session.account) return;
        const userBal = D.session.balances[state.collateralId] || 0n;
        const affordable = E.maxAffordableBorrow(state.offer, state.collateralId, userBal);
        const min = E.big(state.offer.min_deal_amount);
        const max = E.big(state.offer.current_balance);
        setBorrow(E.bigMin(E.bigMax(affordable, min), max));
    });

    D.register("usdc", { update, offers: [FC.OFFER.USDT] });
})();
