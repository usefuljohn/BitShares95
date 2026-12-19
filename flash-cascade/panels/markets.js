/*
 * Flash Funds panel (tab id `markets`, read-only): every SameT flash fund in the shared policy order, with its balance,
 * usable capacity, fee and status. Rows come from engines/markets.js.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const ME = window.MarketsEngine;
    const $ = D.scope("markets");

    const pct = (v) => `${v.toFixed(v < 0.01 ? 4 : 2)}%`;
    if (!FC.PREFER_OWN_FUNDS) $("fund-order").textContent = "Every tab flash-borrows from the first fund in this order that covers the loan: the lowest fee first, then the larger capacity.";
    const status = (why) => (why ? `<span class="rf-bad">${D.esc(why)}</span>` : `<span class="rf-good">can lend</span>`);

    function renderFunds(funds) {
        $("funds").innerHTML = funds.map((f) => {
            if (f.missing) return `<tr><td>—</td><td><code>${f.id}</code> ${D.esc(f.label)}</td><td colspan="4" class="rf-bad">not found on chain</td></tr>`;
            const tag = f.own ? ` <span class="markets-tag held" title="Its fee goes to our operations account">own</span>` : "";
            const cap = f.rank ? D.fmt(f.cap, f.assetId) + (f.maxBts !== null && f.cap === f.maxBts ? " (policy cap)" : "") : "—";
            return `<tr>
                <td>${f.rank || "—"}</td>
                <td><code>${f.id}</code> ${D.esc(f.label)}${tag}</td>
                <td>${D.esc(D.fmt(f.balance, f.assetId))}${f.unpaid > 0n ? ` <span class="rf-bad">(${D.esc(D.fmt(f.unpaid, f.assetId))} unpaid)</span>` : ""}</td>
                <td>${D.esc(cap)}</td>
                <td>${f.feePpm} PPM (${pct(f.feePct)})</td>
                <td>${status(f.why)}</td>
            </tr>`;
        }).join("");
        const ok = funds.filter((f) => f.rank).length;
        $("fund-badge").textContent = `${ok} of ${funds.length} usable`;
    }

    async function update() {
        const gen = D.session.gen;
        $("fund-badge").textContent = "Loading";
        const objs = await D.objects(ME.OBJECTS);
        if (gen !== D.session.gen) return;
        renderFunds(ME.rows(objs).funds);
    }

    D.register("markets", { update });
})();
