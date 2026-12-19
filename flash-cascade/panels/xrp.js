/*
 * XRP panel: short IOB.XRP against BTS through engines/xrp.js. Borrows from offer 1.21.670 against BTS
 * or IOB.BTSXRP shares (held, or minted in the same transaction), sells in pool 1.19.133, and shows
 * the position it leaves.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const XE = window.XrpEngine;
    const { ID, POOL, OFFER } = FC;
    const $ = D.scope("xrp");
    const XRP = ID.IOB_XRP, LP = ID.LP_BTS_XRP;

    const BALANCES = [ID.BTS, XRP, LP];
    const state = { market: null, collateral: "bts", funding: "auto" };
    const output = D.bundle($("bundle"), {
        appName: "FlashCascade XRP",
        filename: () => `xrp_short_${D.session.account.id}_${Date.now()}.json`
    });

    const PREC = FC.asset(XRP).precision;
    const units = (v) => Number(v) / 10 ** PREC;
    const btsNum = (n) => Math.round(n).toLocaleString("en-US");
    const vsSpot = (p, spot) => `${((p / spot - 1) * 100).toFixed(1)}% vs spot`;

    function setBorrow(u) {
        $("borrow").value = Math.max(0, u).toFixed(PREC);
        $("borrow-slider").value = Math.max(0, u);
        run();
    }

    function renderMarket() {
        const m = state.market, o = m.offer;
        if (!o || !m.pool) return;
        const [resXrp, resBts] = FC.reserves(m.pool, XRP);
        const spot = XE.spotOf(m.pool);
        const why = FC.offerInactiveReason(o, null, true);
        const perXrp = (id) => {
            const r = FC.collateralRatio(o, id);
            return r ? (Number(r.quote) / 10 ** FC.asset(id).precision) / units(r.base) : null;
        };
        const btsPer = perXrp(ID.BTS), lpPer = perXrp(LP);
        const shareBts = m.lpSupply > 0n ? Number(XE.shareValueBts(m.pool, 10n ** 5n, m.lpSupply)) / 1e5 : 0;
        const rows = [
            [`Offer ${o.id}`, `${why || "can lend"} · ${FC.amt(o.current_balance, XRP)} available`],
            ["Min deal / fee / term", `${FC.amt(o.min_deal_amount, XRP)} / ${(Number(o.fee_rate) / 10000).toFixed(2)}% flat / ${Math.round(Number(o.max_duration_seconds) / 86400)} days`],
            ["BTS collateral", btsPer ? `${btsNum(btsPer)} BTS per XRP (${(btsPer / spot).toFixed(3)}× its value)` : "not accepted"],
            ["IOB.BTSXRP collateral", lpPer ? `${btsNum(lpPer)} shares per XRP (${((lpPer * shareBts) / spot).toFixed(3)}× its value)` : "not accepted"],
            [`Pool ${POOL.BTS_XRP}`, `${FC.amt(resBts, ID.BTS, 0)} / ${FC.amt(resXrp, XRP)} · fee ${(Number(m.pool.taker_fee_percent) / 100).toFixed(2)}%`],
            ["XRP spot", `${btsNum(spot)} BTS · 1 IOB.BTSXRP ≈ ${shareBts.toFixed(2)} BTS`],
            ["SameT flash funds", `${m.funds.length} available`]
        ];
        $("market").innerHTML = rows.map(([k, v]) => `<div class="market-row"><span>${D.esc(k)}</span><strong>${D.esc(v)}</strong></div>`).join("");

        const min = units(o.min_deal_amount), max = Math.max(units(o.current_balance), min);
        $("borrow-slider").min = $("borrow").min = min;
        $("borrow-slider").max = $("borrow").max = max;
        $("preset-min").textContent = `Min (${min})`;
        $("hint-borrow").textContent = `From offer ${o.id}: ${FC.amt(o.current_balance, XRP)} available, minimum deal ${FC.amt(o.min_deal_amount, XRP)}.`;
        const cur = parseFloat($("borrow").value);
        if (!(cur > 0) || cur > max) { $("borrow").value = min.toFixed(PREC); $("borrow-slider").value = min; }

        const fund = $("fund").value;
        $("fund").innerHTML = `<option value="">${D.esc(FC.AUTO_FUND_LABEL)}</option>` + m.funds.map((f) =>
            `<option value="${D.esc(f.id)}">${D.esc(f.id)} · ${D.esc(f.label)} · cap ${FC.amt(f.cap, ID.BTS, 0)}</option>`).join("");
        $("fund").value = fund;
    }

    async function run() {
        const { account, balances } = D.session;
        if (!account || !state.market) return D.showSim($, output, null);

        const r = XE.simulate(state.market, {
            account: account.id,
            balances,
            borrowAmount: FC.decimalUnits($("borrow").value || "0", PREC) || 0n,
            collateral: state.collateral,
            funding: state.funding,
            slippageBps: BigInt($("slippage").value),
            preferredFundId: $("fund").value || null,
            allowInactive: $("dry-run").checked,
            now: await D.chainNow().catch(() => new Date())
        });

        const error = r.error ? `<p class="rf-bad">⚠️ ${D.esc(r.error)}</p>${r.remedy ? `<p>${D.esc(r.remedy)}</p>` : ""}` : "";
        D.showSim($, output, {
            badge: r.isFeasible ? r.badge : "Not feasible",
            summary: error + (r.summary || ""),
            ops: r.isFeasible ? r.ops : null,
            dryRun: r.isDryRun,
            dryRunReason: `offer ${OFFER.XRP} is ${FC.offerInactiveReason(state.market.offer, null, true) || "inactive"}`
        });
        $("warning").textContent = r.warning ? `⚠️ ${r.warning}` : "";
        $("warning").classList.toggle("hidden", !r.warning);
        renderDiag(r);
        renderPosition(r.isFeasible ? r.position : null);
    }

    function renderDiag(r) {
        const m = r.metrics;
        if (!m) { $("diag").innerHTML = ""; return; }
        const cls = r.isFeasible ? "solvency-good" : "solvency-short";
        const box = (n, title, value, sub, c = "") =>
            `<div class="diag-box ${c}"><div class="diag-label">${n}. ${title}</div><div class="diag-val">${value}</div><div class="diag-sub">${sub}</div></div>`;
        const colSub = r.collateral === "lp"
            ? (m.mint ? `${m.heldShares > 0n ? `${FC.amt(m.heldShares, LP)} held + ` : ""}minted` : "Held shares")
            : (r.funding === "flash" ? `Flash fund ${m.fundLabel || m.fundId || "—"}` : "Wallet BTS");
        const net = m.netCost === undefined ? "—" : m.netCost >= 0n ? `−${FC.amt(m.netCost, ID.BTS)}` : `+${FC.amt(-m.netCost, ID.BTS)}`;
        $("diag").innerHTML = [
            box("01", "Collateral", FC.amt(m.pledge, m.colId), colSub, cls),
            box("02", "BTS spent first", FC.amt(m.outlay, ID.BTS), r.funding === "flash" ? "Flash-borrowed" : "From the wallet"),
            box("03", "Borrowed", FC.amt(m.borrow, XRP), `Sale loses ${(Number(m.loss) / 100).toFixed(2)}%`),
            box("04", "BTS back", `~${FC.amt(m.expectedBts, ID.BTS)}`, `Min ${FC.amt(m.minBts, ID.BTS)}`),
            box("05", "Net BTS", net, m.walletNeeded !== undefined ? `Wallet needs ${FC.amt(m.walletNeeded, ID.BTS)}` : "", cls)
        ].join("");
    }

    function renderPosition(p) {
        $("position").classList.toggle("hidden", !p);
        if (!p) return;
        const close = p.closeNow === null ? "pool can't fill it"
            : `${p.closeNow >= 0n ? "+" : "−"}${FC.amt(p.closeNow < 0n ? -p.closeNow : p.closeNow, ID.BTS)}`;
        const rows = [
            ["IOB.XRP owed", `${FC.amt(p.owed, XRP)} (${FC.amt(p.debt, XRP)} + ${FC.amt(p.creditFee, XRP)} fee)`],
            ["Due", `${p.due.toISOString().slice(0, 10)} (${p.days} days)`],
            ["Collateral worth now", FC.amt(p.collateralValue, ID.BTS)],
            ["Buy back right after this trade", p.buyBack === null ? "—" : `${FC.amt(p.buyBack, ID.BTS)} (${close})`],
            ["Break-even XRP price", `${btsNum(p.breakEven)} BTS (${vsSpot(p.breakEven, p.spot)})`],
            ["Walk-away XRP price", `${btsNum(p.walkAway)} BTS (${vsSpot(p.walkAway, p.spot)})`],
            ["Most you can lose", p.maxLoss === null ? "the shares' value when you walk away, less the sale's BTS" : FC.amt(p.maxLoss, ID.BTS)]
        ];
        $("position-table").innerHTML = rows.map(([k, v]) => `<tr><td>${D.esc(k)}</td><td>${D.esc(v)}</td></tr>`).join("");
        $("position-note").textContent = `Spot ${btsNum(p.spot)} BTS per XRP in pool ${POOL.BTS_XRP}. ` +
            "Below break-even, buying the XRP back costs less than the sale paid. Above walk-away, repaying costs more than the collateral is worth, so letting the deal expire loses less." +
            (p.collateral === "lp" ? " The shares hold IOB.XRP, so their value rises with XRP: walk-away is where they're worth what repaying costs." : "");
    }

    async function update() {
        const gen = D.session.gen;
        const objs = await D.objects(XE.OBJECTS);
        if (gen !== D.session.gen) return;
        state.market = XE.marketFrom(objs);
        renderMarket();
        D.renderBalances($, BALANCES);
        run();
    }

    // ---------- controls ----------
    D.bindGroup("#panel-xrp [data-collateral]", (card) => { state.collateral = card.dataset.collateral; run(); });
    D.bindGroup("#panel-xrp [data-funding]", (card) => { state.funding = card.dataset.funding; run(); });
    for (const btn of document.querySelectorAll("#panel-xrp [data-preset]")) {
        btn.addEventListener("click", () => {
            const o = state.market && state.market.offer;
            if (!o) return;
            const p = btn.dataset.preset;
            const min = units(o.min_deal_amount);
            setBorrow(p === "min" ? min : Math.max(min, Math.floor(units(o.current_balance) * Number(p) * 10 ** PREC) / 10 ** PREC));
        });
    }
    $("borrow").addEventListener("input", () => { $("borrow-slider").value = parseFloat($("borrow").value) || 0; run(); });
    $("borrow-slider").addEventListener("input", () => { $("borrow").value = parseFloat($("borrow-slider").value).toFixed(PREC); run(); });
    for (const id of ["slippage", "fund", "dry-run"]) $(id).addEventListener("input", run);

    D.register("xrp", { update, offers: [OFFER.XRP], pinned: true });
})();
