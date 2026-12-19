/*
 * Cascade panel: leverage cascades through engines/cascade.js. Re-simulates on every control change.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const CE = window.CascadeEngine;
    const { ID, OFFER, POOL } = FC;
    const $ = D.scope("cascade");

    const state = { market: null, mode: "direct-bts", lpId: null, borrow: "USDT" };
    const output = D.bundle($("bundle"), {
        appName: "Flash Cascade",
        filename: () => `cascade_bundle_${D.session.account.id}.json`
    });

    const BALANCES = [ID.BTS, ID.BTC, ID.USDT, ID.USDC, ID.BITEUR, ID.IOB_XRP, ID.IOB_XLM, ID.TWENTIX,
        ID.LP_BTS_BTC, ID.LP_BTS_USDT, ID.LP_BTS_XRP, ID.LP_BTS_XLM, ID.LP_BTS_TWENTIX];
    const borrowId = () => CE.BORROW[state.borrow];

    function renderMarket() {
        const { market } = state;
        const bid = borrowId();
        // BTS collateral spills over to the asset's later offers, so its capacity is their total
        const offers = (state.mode === "direct-bts" ? market.offerChain[bid] : [market.offers[bid]]).filter(Boolean);
        const lead = market.offers[bid];
        const why = FC.offerInactiveReason(lead, null, true);
        const prices = CE.prices(market);
        const lp = CE.LP[CE.collateralOf(state)];
        const lpPool = lp && market.pools[lp.pool];
        const lpRow = lp ? [[`${lp.name} pool`, lpPool ? (() => {
            const [bts, pair] = FC.reserves(lpPool, ID.BTS);
            const btsPerPair = pair > 0n ? (Number(bts) / 1e5) / (Number(pair) / 10 ** FC.asset(lp.pair).precision) : 0;
            return `${lp.pool} · ${btsPerPair.toLocaleString("en-US", { maximumFractionDigits: 2 })} BTS per ${FC.label(lp.pair)}`;
        })() : `${lp.pool} (not loaded)`]] : [];
        $("market").innerHTML = [
            [`Offer (${FC.label(bid)})`, lead ? `${lead.id} · ${why || "active"} · min ${FC.amt(lead.min_deal_amount, bid)}` : "not loaded"],
            ["Active offer capacity", FC.amt(offers.reduce((sum, o) => sum + FC.big(o.current_balance), 0n), bid)],
            ["Sale to BTS", bid === ID.BITEUR ? `pool ${POOL.BTS_EUR}` : bid === ID.USDC ? `pools ${POOL.USDC_USDT}, ${POOL.BTS_USDT}` : `pool ${POOL.BTS_USDT}`],
            ["BTS price", `$${prices.bts.toFixed(5)}`],
            ["BTWTY.BTC price", `$${prices.btc.toFixed(2)}`],
            ...lpRow
        ].map(([k, v]) => `<div class="market-row"><span>${k}</span><strong>${D.esc(v)}</strong></div>`).join("");
    }

    function renderHints() {
        const lpId = CE.collateralOf(state);
        const lp = CE.LP[lpId];
        if (!lp) {
            $("hint-flash").textContent = state.mode === "direct-bts"
                ? "Forces a BTS flash loan to supply the credit collateral instead of held BTS."
                : "Not used: BTC collateral comes from held BTWTY.BTC.";
            $("hint-bootstrap").textContent = "Applies to the LP strategies only.";
            $("hint-buy-pair").textContent = "Applies to the LP strategies only.";
            return;
        }
        const pair = FC.label(lp.pair);
        const heldPair = D.session.account ? D.session.balances[lp.pair] || 0n : null;
        $("hint-buy-pair").textContent = heldPair === null
            ? `Buys any ${pair} shortfall with BTS in pool ${lp.pool} before minting.`
            : `Held: ${FC.amt(heldPair, lp.pair)}. Any shortfall is bought with BTS in pool ${lp.pool} before minting.`;
        $("hint-flash").textContent = `Forces a BTS flash loan for the BTS side of the ${lp.name} mint (pool ${lp.pool}).`;
        $("hint-bootstrap").textContent = D.session.account && !(D.session.balances[lpId] > 0n)
            ? `No ${FC.label(lpId)} held: new shares are minted from held BTS + ${pair}.`
            : `Mints new ${FC.label(lpId)} shares from held BTS + ${pair} instead of pledging held shares.`;
    }

    function renderDiag(d, dryRun = false) {
        const panel = $("diag");
        panel.classList.toggle("hidden", !d);
        if (!d) return;
        const box = (n, title, value, sub, cls = "") =>
            `<div class="diag-box ${cls}"><div class="diag-label">${n}. ${title}</div><div class="diag-val">${value}</div><div class="diag-sub">${sub}</div></div>`;
        panel.innerHTML = `
            <div class="diagnostic-header">
                <span class="diagnostic-title">⚡ Feasibility &amp; Solvency</span>
                <span class="diagnostic-badge ${dryRun ? "badge-warn" : d.isFeasible ? "badge-good" : "badge-danger"}">${dryRun ? "🧪 Dry run" : d.isFeasible ? "✅ Feasible" : "⚠️ Action required"}</span>
            </div>
            <div class="diagnostic-grid">
                ${box(1, "Deal &amp; Collateral", d.borrowFormatted, `Pledges <strong>${d.collateralFormatted}</strong> (offer ${d.offerId})`)}
                ${box(2, "Flash Loan", d.flashLoanFormatted, d.flashFundSubtext)}
                ${box(3, "Swap Returns", d.swapProceedsFormatted, d.swapRouteSubtext)}
                ${box(4, "Wallet Net Solvency", d.netDeficitFormatted, `Wallet: <strong>${d.walletBalanceFormatted}</strong> (${d.solvencySubtext})`, d.isFeasible ? "solvency-good" : "solvency-short")}
            </div>
            ${d.remedy && !dryRun ? `<div class="remedy-banner ${d.isFeasible ? "remedy-info" : "remedy-warn"}">💡 <span>${d.remedy}</span></div>` : ""}`;
    }

    async function run() {
        renderHints();
        const { account, balances } = D.session;
        if (!account || !state.market) {
            renderDiag(null);
            return D.showSim($, output, null);
        }
        renderMarket();
        const r = CE.simulate(state.market, {
            account: account.id,
            balances,
            mode: state.mode,
            lpId: state.lpId,
            borrowAsset: state.borrow,
            forceFlash: $("force-flash").checked,
            bootstrap: $("bootstrap").checked,
            buyPair: $("buy-pair").checked,
            requestedBorrow: FC.parseAmount($("swap-cap").value, FC.asset(borrowId()).precision, 40),
            now: await D.chainNow().catch(() => new Date())
        });
        D.showSim($, output, r);
        renderDiag(r.diag, !!r.dryRun);
    }

    async function update() {
        const gen = D.session.gen;
        const objs = await D.objects(CE.OBJECTS);
        if (gen !== D.session.gen) return;
        const missing = [OFFER.USDT, OFFER.USDC, POOL.BTS_USDT, POOL.BTS_BTC, POOL.USDC_USDT].filter((id) => !objs[id]);
        if (missing.length) throw new Error(`Could not fetch ${missing.join(", ")}`);
        state.market = CE.marketFrom(objs);
        renderMarket();
        D.renderBalances($, BALANCES);
        run();
    }

    // ---------- controls ----------
    D.bindGroup("#panel-cascade [data-asset]", (btn) => {
        state.borrow = btn.dataset.asset;
        $("label-swap-cap").textContent = `Target Borrow Amount (${FC.label(borrowId())})`;
        if (state.market) renderMarket();
        run();
    });
    D.bindGroup("#panel-cascade [data-mode]", (card) => {
        state.mode = card.dataset.mode;
        state.lpId = card.dataset.lp || null;
        if (state.market) renderMarket();
        run();
    });
    for (const id of ["force-flash", "bootstrap", "buy-pair"]) $(id).addEventListener("change", run);
    $("swap-cap").addEventListener("input", run);

    D.register("cascade", { update, offers: [OFFER.USDT, OFFER.USDC, OFFER.USDC_30D, OFFER.BITEUR] });
})();
