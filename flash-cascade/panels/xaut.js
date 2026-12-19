/*
 * XAUT panel: short XBTSX.XAUT against BTS through engines/xaut.js. Borrows from offer 1.21.672 with
 * liquid or flash-borrowed BTS, sells via pools 1.19.473 and 1.19.48, and shows the position it leaves.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const XE = window.XautEngine;
    const { ID, POOL, OFFER } = FC;
    const $ = D.scope("xaut");

    const BALANCES = [ID.BTS, ID.USDT, ID.XAUT];
    const state = { market: null, mode: "auto" };
    const output = D.bundle($("bundle"), {
        appName: "FlashCascade XAUT",
        filename: () => `xaut_short_${D.session.account.id}_${Date.now()}.json`
    });

    const PREC = FC.asset(ID.XAUT).precision;
    const units = (v) => Number(v) / 10 ** PREC;
    const pctBps = (bps) => `${(Number(bps) / 100).toFixed(2)}%`;
    const btsNum = (n) => Math.round(n).toLocaleString("en-US");

    function setBorrow(u) {
        $("borrow").value = Math.max(0, u).toFixed(PREC);
        $("borrow-slider").value = Math.max(0, u);
        run();
    }

    function renderMarket() {
        const m = state.market, o = m.offer;
        if (!o || !m.xautPool || !m.usdtPool) return;
        const [resXaut, resUsdt] = FC.reserves(m.xautPool, ID.XAUT);
        const [resUsdt48, resBts] = FC.reserves(m.usdtPool, ID.USDT);
        const usdtPerXaut = units(resXaut) ? (Number(resUsdt) / 1e6) / units(resXaut) : 0;
        const btsPerUsdt = Number(resUsdt48) ? (Number(resBts) / 1e5) / (Number(resUsdt48) / 1e6) : 0;
        const ratio = FC.collateralRatio(o, ID.BTS);
        const why = FC.offerInactiveReason(o, null, true);
        const rows = [
            [`Offer ${o.id}`, `${why || "can lend"} · ${FC.amt(o.current_balance, ID.XAUT)} available`],
            ["Min deal / fee / term", `${FC.amt(o.min_deal_amount, ID.XAUT)} / ${(Number(o.fee_rate) / 10000).toFixed(2)}% flat / ${Math.round(Number(o.max_duration_seconds) / 86400)} days`],
            ["Collateral", ratio ? `${btsNum((Number(ratio.quote) / 1e5) / units(ratio.base))} BTS per XAUT` : "doesn't take BTS"],
            [`Pool ${POOL.USDT_XAUT}`, `${FC.amt(resUsdt, ID.USDT)} / ${FC.amt(resXaut, ID.XAUT)} · ${usdtPerXaut.toFixed(0)} USDT per XAUT`],
            [`Pool ${POOL.BTS_USDT}`, `${btsPerUsdt.toFixed(1)} BTS per USDT`],
            ["XAUT spot", `${btsNum(usdtPerXaut * btsPerUsdt)} BTS`],
            ["SameT flash funds", `${m.funds.length} available`]
        ];
        $("market").innerHTML = rows.map(([k, v]) => `<div class="market-row"><span>${D.esc(k)}</span><strong>${D.esc(v)}</strong></div>`).join("");

        const min = units(o.min_deal_amount), max = units(o.current_balance);
        $("borrow-slider").min = $("borrow").min = min;
        $("borrow-slider").max = $("borrow").max = max;
        $("preset-min").textContent = `Min (${min})`;
        $("hint-borrow").textContent = `From offer ${o.id}: ${FC.amt(o.current_balance, ID.XAUT)} available.`;
        // Start at the impact-limited size, not the full balance: pool 1.19.473 is shallow
        const cur = parseFloat($("borrow").value);
        if (!(cur > 0) || cur > max) {
            const fit = XE.maxBorrowForImpact(m, BigInt($("impact").value));
            const start = fit !== null ? units(fit) : min;
            $("borrow").value = start.toFixed(PREC);
            $("borrow-slider").value = start;
        }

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
            mode: state.mode,
            slippageBps: BigInt($("slippage").value),
            impactLimitBps: BigInt($("impact").value),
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
            dryRunReason: `offer ${OFFER.XAUT} is ${FC.offerInactiveReason(state.market.offer, null, true) || "inactive"}`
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
        $("diag").innerHTML = [
            box("01", "Collateral", FC.amt(m.collateral, ID.BTS), r.mode === "flash" ? `Flash fund ${m.fundLabel || m.fundId || "—"}` : "Wallet BTS", cls),
            box("02", "Borrowed", FC.amt(m.borrow, ID.XAUT), `Pool ${POOL.USDT_XAUT} loss ${pctBps(m.impact)}`, m.impact > BigInt($("impact").value) ? "solvency-short" : ""),
            box("03", "After hop 1", `~${FC.amt(m.expectedUsdt, ID.USDT)}`, `Min ${FC.amt(m.minUsdt, ID.USDT)}`),
            box("04", "BTS back", `~${FC.amt(m.expectedBts, ID.BTS)}`, `Min ${FC.amt(m.minBts, ID.BTS)}`),
            box("05", "BTS locked", m.netLocked !== undefined ? FC.amt(m.netLocked, ID.BTS) : "—", `Wallet needs ${FC.amt(m.walletNeeded, ID.BTS)}`, cls)
        ].join("");
    }

    function renderPosition(p) {
        $("position").classList.toggle("hidden", !p);
        if (!p) return;
        const close = p.closeNow === null ? "pool can't fill it"
            : `${p.closeNow >= 0n ? "+" : "−"}${FC.amt(p.closeNow < 0n ? -p.closeNow : p.closeNow, ID.BTS)}`;
        const rows = [
            ["XAUT owed", `${FC.amt(p.owed, ID.XAUT)} (${FC.amt(p.debt, ID.XAUT)} + ${FC.amt(p.creditFee, ID.XAUT)} fee)`],
            ["Due", `${p.due.toISOString().slice(0, 10)} (${p.days} days)`],
            ["Buy back right after this trade", p.buyBack === null ? "—" : `${FC.amt(p.buyBack, ID.BTS)} (${close})`],
            ["Break-even XAUT price", `${btsNum(p.breakEven)} BTS (${((p.breakEven / p.spot - 1) * 100).toFixed(1)}% vs spot)`],
            ["Walk-away XAUT price", `${btsNum(p.walkAway)} BTS (${((p.walkAway / p.spot - 1) * 100).toFixed(1)}% vs spot)`],
            ["Most you can lose", FC.amt(p.maxLoss, ID.BTS)]
        ];
        $("position-table").innerHTML = rows.map(([k, v]) => `<tr><td>${D.esc(k)}</td><td>${D.esc(v)}</td></tr>`).join("");
        $("position-note").textContent = `Spot ${btsNum(p.spot)} BTS per XAUT across pools ${POOL.USDT_XAUT} and ${POOL.BTS_USDT}. ` +
            "Below break-even, buying the XAUT back costs less than the swaps paid. Above walk-away, repaying costs more than the collateral, so letting the deal expire loses less.";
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
    D.bindGroup("#panel-xaut [data-mode]", (card) => { state.mode = card.dataset.mode; run(); });
    for (const btn of document.querySelectorAll("#panel-xaut [data-preset]")) {
        btn.addEventListener("click", () => {
            const o = state.market && state.market.offer;
            if (!o) return;
            const p = btn.dataset.preset;
            if (p === "impact") {
                const fit = XE.maxBorrowForImpact(state.market, BigInt($("impact").value));
                return setBorrow(units(fit !== null ? fit : o.min_deal_amount));
            }
            setBorrow(p === "min" ? units(o.min_deal_amount) : units(o.current_balance) * Number(p));
        });
    }
    $("borrow").addEventListener("input", () => { $("borrow-slider").value = parseFloat($("borrow").value) || 0; run(); });
    $("borrow-slider").addEventListener("input", () => { $("borrow").value = parseFloat($("borrow-slider").value).toFixed(PREC); run(); });
    for (const id of ["slippage", "impact", "fund", "dry-run"]) $(id).addEventListener("input", run);

    D.register("xaut", { update, offers: [OFFER.XAUT] });
})();
