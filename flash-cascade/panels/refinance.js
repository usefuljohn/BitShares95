/*
 * Refinance panel: keeps the deal selection and re-runs RefinanceEngine.buildOperations
 * (engines/refinance.js) on every change. Account, balances and deals come from the dashboard session.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const E = window.RefinanceEngine;
    const { ID, POOL } = FC;
    const $ = D.scope("refinance");

    const OFFER_IDS = [...FC.OFFER_ORDER[ID.USDC], ...FC.OFFER_ORDER[ID.USDT]]; // priority order
    const DAY_MS = 86400e3;
    const PRESETS = [
        { label: "Due within 24h", ms: DAY_MS },
        { label: "Within 7 days", ms: 7 * DAY_MS },
        { label: "Within 30 days", ms: 30 * DAY_MS }
    ];

    const state = {
        accountId: null,
        allOffers: [],
        pool: null,
        flashFunds: [],
        deals: [],          // sorted soonest maturity first
        selected: new Set(),
        result: null,
        runId: 0
    };
    const output = D.bundle($("bundle-ops"), {
        appName: "BitShares Chained Refinance Tool",
        filename: () => `refinance_bundle_batch_${state.result.included.length}_deals_${state.accountId}.json`
    });

    const fmt = D.fmt;
    const esc = D.esc;
    const fmtTotals = (totals) => Object.keys(totals).sort().map((k) => fmt(totals[k], k)).join(" / ") || "-";
    const feePct = (rate) => `${(Number(rate) / 10000).toFixed(3)}%`;

    function maturity(deal) {
        const diff = (FC.parseChainTime(deal.latest_repay_time) - D.session.chainTime) / 1000;
        if (diff < 0) return { text: "Overdue", cls: "danger" };
        const days = diff / 86400;
        return { text: `${days.toFixed(1)} days`, cls: days < 1 ? "danger" : days < 7 ? "warning" : "good" };
    }

    // ---------- loading ----------
    async function update() {
        const { gen, account, deals } = D.session;
        $("setup").classList.toggle("hidden", !account);
        $("deals-section").classList.toggle("hidden", !account);
        $("deals-placeholder").classList.toggle("hidden", !!account);
        if (!account) {
            $("deal-badge").textContent = "No account";
            recompute();
            return;
        }

        const objs = await D.objects([...OFFER_IDS, POOL.USDC_USDT, ...FC.FLASH_FUNDS.map((f) => f.id)]);
        const allOffers = OFFER_IDS.map((id) => objs[id]).filter(Boolean);
        if (allOffers.length !== OFFER_IDS.length) throw new Error(`Failed to fetch credit offers ${OFFER_IDS.join(", ")}`);

        const assetIds = new Set([ID.BTS, ...allOffers.flatMap((o) => [o.asset_type, ...(o.acceptable_collateral || []).map((c) => c[0])]), ...deals.flatMap((d) => [d.debt_asset, d.collateral_asset])]);
        await D.objects([...assetIds]);
        if (gen !== D.session.gen) return;

        const dealIds = new Set(deals.map((d) => d.id));
        Object.assign(state, {
            accountId: account.id, allOffers, pool: objs[POOL.USDC_USDT], flashFunds: FC.flashFundsFrom(objs),
            deals: deals.slice().sort((a, b) => a.latest_repay_time.localeCompare(b.latest_repay_time) || a.id.localeCompare(b.id)),
            selected: state.accountId === account.id ? new Set([...state.selected].filter((id) => dealIds.has(id))) : new Set()
        });

        renderSetup();
        renderDeals();
        recompute();
    }

    // ---------- setup panel ----------
    // Usable offers in priority order; the engine takes the first that fits each deal
    function routedOffers() {
        return state.allOffers.filter((o) => !E.offerUnusableReason(o, state.accountId, D.session.chainTime));
    }

    function renderSetup() {
        const { balances } = D.session;
        renderCollateralOptions();
        const biggest = state.flashFunds.length && state.flashFunds.reduce((m, f) => (f.cap > m.cap ? f : m));
        $("flash-hint").textContent = biggest
            ? `Up to ${fmt(biggest.cap, ID.BTS)} from fund ${biggest.id} (${biggest.label}), borrowed and repaid inside the same transaction.`
            : "No SameT fund currently has BTS to lend.";
        $("opt-flash").disabled = !biggest;
        $("wallet-stats").innerHTML = [...new Set([ID.BTS, ...state.allOffers.map((o) => o.asset_type)])].map((aid) =>
            `<div class="stat-box"><span class="stat-label">${esc(D.asset(aid).symbol)}</span>
             <span class="stat-value">${esc(D.fmtNum(balances[aid] || 0n, D.asset(aid).precision))}</span></div>`).join("");
    }

    function renderCollateralOptions() {
        const previous = $("collateral").value || "auto", acceptedBy = {};
        for (const o of routedOffers()) for (const c of o.acceptable_collateral || []) (acceptedBy[c[0]] = acceptedBy[c[0]] || []).push(o.id);
        $("collateral").innerHTML = [`<option value="auto">Auto: each deal keeps its own collateral</option>`,
            ...Object.keys(acceptedBy).map((aid) => `<option value="${esc(aid)}">${esc(D.asset(aid).symbol)} (${esc(D.fmtNum(D.session.balances[aid] || 0n, D.asset(aid).precision))} in wallet)</option>`)
        ].join("");
        $("collateral").value = acceptedBy[previous] ? previous : "auto";
    }

    // ---------- deals panel ----------
    const presetDeals = (preset) => E.selectExpiring(state.deals, D.session.chainTime, preset.ms);

    function renderDeals() {
        $("deal-badge").textContent = `${state.deals.length} deals · ${D.session.account.name}`;
        $("presets").innerHTML = PRESETS.map((p, i) =>
            `<button type="button" class="btn-secondary btn-xs" data-preset="${i}">${esc(p.label)} (${presetDeals(p).length})</button>`).join("")
            + `<button type="button" class="btn-secondary btn-xs" data-preset="clear">Clear</button>`;

        $("deals-tbody").innerHTML = state.deals.map((d) => {
            const m = maturity(d);
            return `<tr>
                <td><input type="checkbox" data-deal="${esc(d.id)}" aria-label="Select ${esc(d.id)}"${state.selected.has(d.id) ? " checked" : ""}></td>
                <td><code>${esc(d.id)}</code></td>
                <td><strong>${esc(fmt(BigInt(d.debt_amount), d.debt_asset))}</strong></td>
                <td><code>${esc(fmt(BigInt(d.collateral_amount), d.collateral_asset))}</code></td>
                <td><span class="maturity-badge ${m.cls}">${esc(m.text)}</span></td>
                <td>${feePct(d.fee_rate)}</td>
            </tr>`;
        }).join("");
        syncSelectionUi();
    }

    const selectedDeals = () => state.deals.filter((d) => state.selected.has(d.id));

    function syncSelectionUi() {
        const sel = selectedDeals();
        $("sel-count").textContent = `${sel.length} / ${state.deals.length}`;
        $("sel-debt").textContent = fmtTotals(E.debtTotals(sel));
        $("select-all").checked = sel.length > 0 && sel.length === state.deals.length;
        $("select-all").indeterminate = sel.length > 0 && sel.length < state.deals.length;
        for (const box of $("deals-tbody").querySelectorAll("input[data-deal]")) box.checked = state.selected.has(box.dataset.deal);
    }

    // ---------- simulation & results ----------
    function recompute() {
        const runId = ++state.runId;
        const deals = D.session.account ? selectedDeals() : [];
        const offers = D.session.account ? routedOffers() : [];
        state.result = null;

        if (!deals.length || !offers.length) {
            $("results-section").classList.add("hidden");
            $("results-placeholder").classList.remove("hidden");
            $("results-placeholder").innerHTML = `<p>${!D.session.account || offers.length
                ? "Select deals (or use a preset) to simulate the chained refinance."
                : "No credit offer is usable right now."}</p>`;
            $("result-badge").textContent = "Awaiting selection";
            return;
        }

        const colPref = $("collateral").value === "auto" ? null : $("collateral").value;
        const res = E.buildOperations(deals, offers, state.pool, D.session.balances, state.accountId, {
            colPref,
            strictCap: $("opt-strict-cap").checked,
            keepOrder: $("opt-keep-order").checked,
            flashFunds: $("opt-flash").checked ? state.flashFunds : []
        });
        state.result = res;

        $("results-placeholder").classList.add("hidden");
        $("results-section").classList.remove("hidden");
        $("result-badge").textContent = `${res.included.length} of ${deals.length} deals included`;
        renderPreflight(res, offers);
        $("fee-warning").classList.add("hidden");

        $("bundle").classList.toggle("hidden", !res.included.length);
        if (!res.included.length) return;
        renderSummary(res, offers, null);
        buildBundle(res, offers, runId);
    }

    function renderPreflight(res, offers) {
        const offerAsset = (id) => offers.find((o) => o.id === id).asset_type;
        $("preflight-tbody").innerHTML = res.rows.map((r, i) => {
            const a = offerAsset(r.offer_id), d = r.detail;
            const detail = r.status === "INCLUDED" ? `${fmt(d, a)} remaining`
                : r.status === "CAPACITY" ? `offer has ${fmt(d, a)}`
                : r.status === "NO COLLATERAL" ? `short ${fmt(d, r.collateral_id)}`
                : r.status === "BELOW MIN" ? `offer minimum ${fmt(d, a)}` : d;
            return `<tr><td>${i + 1}</td><td><code>${esc(r.deal.id)}</code></td><td>${esc(fmt(r.total, r.deal.debt_asset))}</td>
                <td>${r.borrow ? esc(fmt(r.borrow, a)) : "-"}</td><td><code>${esc(r.offer_id)}</code>${r.swap ? ' <span class="reason-badge optimal">+swap</span>' : ""}</td>
                <td><span class="maturity-badge ${r.status === "INCLUDED" ? "good" : "danger"}">${esc(r.status)}</span></td><td>${esc(detail)}</td></tr>`;
        }).join("");
    }

    function renderSummary(res, offers, networkFee) {
        const rows = [
            ["Deals refinanced", `${res.included.length}`],
            ["Debt repaid", fmtTotals(res.repaid)],
            ["Credit fees (flat)", fmtTotals(res.fees)],
            ["New borrow volume", fmtTotals(res.borrowed)],
            ["Collateral pledged", fmtTotals(res.collat_pledged)],
            ...offers.map((o) => [`Offer ${o.id} balance`, `${fmt(BigInt(o.current_balance), o.asset_type)} → ${fmt(res.final_offer_balances[o.id], o.asset_type)}`]),
            ...(res.flash ? [["Flash bridge", `${fmt(res.flash.amount, res.flash.asset_id)} from fund ${res.flash.fund_id} (fee ${fmt(res.flash.fee, res.flash.asset_id)})`]] : []),
            ["Network fee (est.)", networkFee === null ? "estimating..." : networkFee === undefined ? "unavailable" : fmt(networkFee, ID.BTS)],
            ["Operations in transaction", `${res.operations.length}`]
        ];
        $("summary-rows").innerHTML = rows.map(([k, v]) => `<div class="market-row"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("");
    }

    async function buildBundle(res, offers, runId) {
        const fee = D.rpc.call("get_required_fees", [res.operations, ID.BTS])
            .then((fees) => fees.reduce((sum, f) => sum + BigInt((Array.isArray(f) ? f[0] : f).amount), 0n))
            .catch((e) => console.warn("Could not estimate network fee:", e));
        await output.show(res.operations);
        const networkFee = await fee;
        if (runId !== state.runId) return; // selection changed while we were waiting

        renderSummary(res, offers, networkFee);
        const btsLeft = res.final_balances[ID.BTS] || 0n;
        if (networkFee !== undefined && btsLeft < networkFee) {
            $("fee-warning").innerHTML = `⚠️ <span>After this bundle the wallet holds ${esc(fmt(btsLeft, ID.BTS))}, less than the estimated network fee of ${esc(fmt(networkFee, ID.BTS))}. The transaction would fail; free up BTS or refinance fewer deals.</span>`;
            $("fee-warning").classList.remove("hidden");
        }
    }

    // ---------- controls ----------
    for (const id of ["collateral", "opt-flash", "opt-keep-order", "opt-strict-cap"]) {
        $(id).addEventListener("change", recompute);
    }

    $("presets").addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-preset]");
        if (!btn) return;
        const key = btn.dataset.preset;
        state.selected = key === "clear" ? new Set() : new Set(presetDeals(PRESETS[Number(key)]).map((d) => d.id));
        syncSelectionUi();
        recompute();
    });

    $("deals-tbody").addEventListener("change", (e) => {
        const id = e.target.dataset && e.target.dataset.deal;
        if (!id) return;
        if (e.target.checked) state.selected.add(id);
        else state.selected.delete(id);
        syncSelectionUi();
        recompute();
    });

    $("select-all").addEventListener("change", () => {
        state.selected = $("select-all").checked ? new Set(state.deals.map((d) => d.id)) : new Set();
        syncSelectionUi();
        recompute();
    });

    D.register("refinance", { update, offers: OFFER_IDS });
})();
