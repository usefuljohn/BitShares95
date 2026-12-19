/*
 * MPA panel: mint a smartcoin (bitEUR, HONEST.USD or HONEST.XAU) from BTS, deposit it into its BTS
 * pool, borrow USDT or USDC against the LP shares and swap to BTS (or pledge held shares / BTS directly).
 *
 * One tab with a coin picker. Each coin runs the same controller over the generic lib/mpa-lp-cascade.js
 * engine, configured in engines/mpa.js, so its markup is generated here from that config.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const { ID } = FC;

    const STRATEGIES = (cfg) => [
        ["mpa-mint", "⚡ Mint Cascade", `BTS → mint ${cfg.mpaShort} → ${cfg.lpShort} shares → borrow. Flash-borrows the BTS when asked.`, "Default"],
        ["lp", `🌊 ${cfg.lpShort} Roll`, `Pledges ${cfg.lpSymbol} shares you already hold.`],
        ["direct-bts", "🪙 Direct BTS", "Pledges BTS directly against the offer."]
    ];

    function markup(p, cfg) {
        const strategies = STRATEGIES(cfg).map(([mode, title, desc, tag], i) =>
            `<div class="strategy-card${i ? "" : " active"}" data-mode="${mode}">${tag ? `<span class="card-badge">${tag}</span>` : ""}<div class="card-title">${title}</div><div class="card-desc">${desc}</div></div>`).join("");
        return `
            <section class="card">
                <div class="card-header"><h2>${D.esc(cfg.mpaSymbol)} Cascade</h2><span class="badge">Pool ${cfg.poolId}</span></div>
                <div class="card-body">
                    <label class="section-label">Borrow Asset</label>
                    <div class="asset-toggle-group">
                        <button type="button" class="asset-btn active" data-asset="USDT"><span class="asset-icon">💵</span> USDT · 1.21.542</button>
                        <button type="button" class="asset-btn" data-asset="USDC"><span class="asset-icon">🔷</span> USDC · 1.21.533</button>
                    </div>
                    <div class="input-group divider-top">
                        <label for="${p}-borrow">Amount to borrow</label>
                        <input type="number" id="${p}-borrow" step="0.0001" min="0">
                        <div class="range-slider-row"><input type="range" class="range-slider" id="${p}-borrow-slider" step="0.0001" min="0" max="1" value="0"></div>
                        <div class="presets-container">
                            <button type="button" class="btn-chip" data-preset="min" id="${p}-preset-min">Min</button>
                            <button type="button" class="btn-chip" data-preset="0.25">25%</button>
                            <button type="button" class="btn-chip" data-preset="0.5">50%</button>
                            <button type="button" class="btn-chip" data-preset="0.75">75%</button>
                            <button type="button" class="btn-chip btn-gold" data-preset="1" title="Fund the offer's full available balance">★ Max Offer (Full Balance)</button>
                        </div>
                        <span class="input-hint" id="${p}-hint-borrow">Load an account to read the offer.</span>
                    </div>
                    <div class="divider-top">
                        <label class="section-label">Collateral Strategy</label>
                        <div class="strategy-cards-grid">${strategies}</div>
                    </div>
                    <div class="divider-top flex-col" id="${p}-cr-group">
                        <div class="input-group">
                            <label for="${p}-cr">${D.esc(cfg.mpaShort)} collateral ratio <span id="${p}-cr-note"></span></label>
                            <input type="range" class="range-slider" id="${p}-cr" min="1450" max="3000" step="10" value="${cfg.defaultCr}">
                            <span class="input-hint">Ratio the new ${D.esc(cfg.mpaSymbol)} debt is minted at against its feed; a margin call sells back to ${(cfg.tcr / 1000).toFixed(2)}x.</span>
                        </div>
                        <div class="input-group">
                            <label for="${p}-budget">BTS to commit (optional)</label>
                            <div class="input-row">
                                <input type="number" id="${p}-budget" step="100" min="0" placeholder="sized from the borrow amount">
                                <button type="button" class="btn-secondary" id="${p}-btn-max">Max</button>
                            </div>
                            <span class="input-hint">Split between ${D.esc(cfg.mpaSymbol)} collateral and the BTS side of the LP deposit; the borrow amount above still caps the loan. Leave empty to commit what the borrow amount needs.</span>
                        </div>
                    </div>
                    <details class="advanced-accordion divider-top">
                        <summary class="advanced-summary">Advanced Overrides</summary>
                        <div class="flex-col">
                        <div class="input-group">
                            <label for="${p}-slippage">Swap slippage limit</label>
                            <select id="${p}-slippage" class="select-custom">
                                <option value="50">0.5%</option><option value="100" selected>1.0% (default)</option><option value="200">2.0%</option><option value="500">5.0%</option>
                            </select>
                        </div>
                        <div class="input-group">
                            <label for="${p}-fund">SameT flash fund</label>
                            <select id="${p}-fund" class="select-custom"><option value="">Auto</option></select>
                        </div>
                        <div class="checkbox-container">
                            <div class="checkbox-item"><label class="checkbox-label"><input type="checkbox" id="${p}-force-flash" checked><span class="custom-checkbox"></span><span class="label-text">Flash-borrow the BTS (Op 67 &amp; 68)</span></label></div>
                            <div class="checkbox-item"><label class="checkbox-label"><input type="checkbox" id="${p}-dry-run" checked><span class="custom-checkbox"></span><span class="label-text">Simulate when the offer is inactive or doesn't list ${D.esc(cfg.lpShort)}</span></label><div class="checkbox-hint">A dry run shows the operations but can't be signed: the chain would reject it.</div></div>
                        </div>
                        </div>
                    </details>
                    <div class="hidden divider-top" id="${p}-balances">
                        <h3>Balances</h3>
                        <div class="stats-grid" id="${p}-balance-grid"></div>
                    </div>
                    <div class="divider-top">
                        <h3>Market</h3>
                        <div class="market-details" id="${p}-market"></div>
                    </div>
                    <details class="faq-accordion divider-top">
                        <summary class="faq-summary">❓ How the ${D.esc(cfg.mpaShort)} cascade works</summary>
                        <div class="faq-content"><div class="faq-item">
                            <h4>One transaction, up to six steps</h4>
                            <p>1) Flash-borrow BTS from a SameT fund (optional). 2) Lock BTS and mint ${D.esc(cfg.mpaSymbol)} (call_order_update). 3) Deposit it with paired BTS into pool ${cfg.poolId} for ${D.esc(cfg.lpSymbol)}. 4) Borrow USDT (1.21.542) or USDC (1.21.533) against the shares. 5) Swap to BTS via pool 1.19.48 (USDC goes through 1.19.211 first). 6) Repay the flash loan.</p>
                        </div></div>
                    </details>
                </div>
            </section>
            <section class="card">
                <div class="card-header"><h2>Simulation</h2><span class="badge" id="${p}-badge">Awaiting account</span></div>
                <div class="card-body flex-col">
                    <div class="placeholder-msg" id="${p}-placeholder"><p>Load an account above to simulate a ${D.esc(cfg.mpaSymbol)} cascade.</p></div>
                    <div class="hidden flex-col" id="${p}-results">
                        <div class="remedy-banner remedy-warn hidden" id="${p}-warning"></div>
                        <div class="diagnostic-grid" id="${p}-diag"></div>
                        <div class="status-summary card-accent" id="${p}-summary"></div>
                        <div class="hidden" id="${p}-position">
                            <h3>${D.esc(cfg.mpaSymbol)} position</h3>
                            <table class="position-table" id="${p}-position-table"></table>
                            <div class="input-hint" id="${p}-position-note"></div>
                        </div>
                        <div class="hidden" id="${p}-dry-ops"></div>
                        <div id="${p}-bundle"></div>
                    </div>
                </div>
            </section>`;
    }

    function coinPanel(key, EE) {
        const CFG = EE.CONFIG;
        const prefix = `mpa-${key}`;
        const root = document.createElement("main");
        root.className = "grid-layout hidden";
        root.id = prefix;
        root.innerHTML = markup(prefix, CFG);
        if (CFG.theme) root.classList.add(CFG.theme);
        document.getElementById("panel-mpa").appendChild(root);
        const $ = D.scope(prefix);
        const BALANCES = [ID.BTS, CFG.mpaId, CFG.lpId, ID.USDT, ID.USDC];
        const state = { market: null, mode: "mpa-mint", useUsdc: false, callOrder: null };
        const output = D.bundle($("bundle"), {
            appName: `FlashCascade ${CFG.mpaShort}`,
            filename: () => `${key.replace("-", "_")}_cascade_${D.session.account.id}_${Date.now()}.json`
        });

        const borrowId = () => (state.useUsdc ? ID.USDC : ID.USDT);
        const offer = () => state.market && (state.useUsdc ? state.market.offerUsdc : state.market.offerUsdt);
        const units = (v) => Number(v) / 1e6; // USDT and USDC are both precision 6

        function setBorrow(u) {
            $("borrow").value = Math.max(0, u).toFixed(4);
            $("borrow-slider").value = Math.max(0, u);
            run();
        }

        function renderMarket() {
            const m = state.market, o = offer();
            if (!m || !m.pool) return;
            const [poolMpa, poolBts] = FC.reserves(m.pool, CFG.mpaId);
            const spot = poolMpa > 0n ? (Number(poolBts) / 1e5) / (Number(poolMpa) / 10 ** CFG.mpaPrecision) : 0;
            const feedPx = EE.btsPerMpa(EE.feedPrice(m.bitasset, CFG.mpaId), CFG.mpaPrecision);
            const listed = !!(o && FC.collateralRatio(o, CFG.lpId));
            const rows = [
                [`Pool ${CFG.poolId}`, `${EE.amt(poolBts, ID.BTS, 2)} / ${EE.amt(poolMpa, CFG.mpaId)}`],
                [`${CFG.mpaShort} pool / feed`, feedPx ? `${spot.toFixed(2)} / ${feedPx.toFixed(2)} BTS (${((spot / feedPx - 1) * 100).toFixed(2)}%)` : "—"],
                [`Offer ${o ? o.id : "—"}`, o ? `${o.enabled ? "active" : "inactive"} · ${EE.amt(o.current_balance, borrowId())} available` : "unavailable"],
                ["Offer min deal / fee", o ? `${EE.amt(o.min_deal_amount, borrowId())} / ${(Number(o.fee_rate) / 10000).toFixed(4)}%` : "—"],
                [`${CFG.lpShort} as collateral`, listed ? "listed on-chain" : `not listed (dry run at ${CFG.mockLpPerUsdt ? EE.fixed(CFG.mockLpPerUsdt, CFG.lpId) : "—"} ${CFG.lpShort} per 1 ${EE.label(borrowId())})`],
                ["SameT flash funds", `${m.funds.length} available`],
                [`Your ${CFG.mpaSymbol} position`, state.callOrder
                    ? `${EE.amt(state.callOrder.debt, CFG.mpaId)} against ${EE.amt(state.callOrder.collateral, ID.BTS)}`
                    : "none"]
            ];
            // The slider starts where the engine does: the chain's initial ratio plus the config's buffer
            const cf = m.bitasset && m.bitasset.current_feed;
            if (cf) $("cr").min = Number(cf.initial_collateral_ratio || cf.maintenance_collateral_ratio) + (CFG.icrBuffer || 50);
            $("market").innerHTML = rows.map(([k, v]) => `<div class="market-row"><span>${D.esc(k)}</span><strong>${D.esc(v)}</strong></div>`).join("");

            if (o) {
                const min = units(o.min_deal_amount), max = units(o.current_balance);
                $("borrow-slider").min = $("borrow").min = min;
                $("borrow-slider").max = $("borrow").max = max;
                $("preset-min").textContent = `Min (${min.toFixed(2)})`;
                $("hint-borrow").textContent = `From offer ${o.id}: ${EE.amt(o.current_balance, borrowId())} available.`;
                const cur = parseFloat($("borrow").value);
                if (!(cur > 0) || cur > max) { $("borrow").value = max.toFixed(4); $("borrow-slider").value = max; }
            }

            const fund = $("fund").value;
            $("fund").innerHTML = `<option value="">${D.esc(FC.AUTO_FUND_LABEL)}</option>` + m.funds.map((f) =>
                `<option value="${D.esc(f.id)}">${D.esc(f.id)} · ${D.esc(f.label)} · cap ${EE.amt(f.cap, ID.BTS, 0)}</option>`).join("");
            $("fund").value = fund;
        }

        async function run() {
            const { account, balances } = D.session;
            $("cr-note").textContent = `${(Number($("cr").value) / 1000).toFixed(2)}x`;
            $("cr-group").classList.toggle("hidden", state.mode !== "mpa-mint");
            if (!account || !state.market) return D.showSim($, output, null);

            const allowInactive = $("dry-run").checked;
            const r = EE.simulate(state.market, {
                account: account.id,
                balances,
                requestedBorrow: EE.parseAmount($("borrow").value, 6, 0),
                budget: EE.parseAmount($("budget").value, 5, 0) || null,
                mode: state.mode,
                useUsdc: state.useUsdc,
                forceFlash: $("force-flash").checked,
                allowInactive,
                slippageBps: BigInt($("slippage").value),
                preferredFundId: $("fund").value || null,
                cr: Number($("cr").value),
                callOrder: state.callOrder,
                now: await D.chainNow().catch(() => new Date())
            });

            // A dry run's operations can't be signed: show them without the signing bundle
            const dry = r.isFeasible && r.isDryRun;
            const error = r.error ? `<p class="rf-bad">⚠️ ${D.esc(r.error)}</p>${r.remedy ? `<p>${D.esc(r.remedy)}</p>` : ""}` : "";
            D.showSim($, output, { badge: dry ? `DRY RUN · ${r.badge}` : r.badge, summary: error + (r.summary || ""), ops: r.isFeasible && !dry ? r.ops : null });
            $("warning").textContent = r.warning ? `⚠️ ${r.warning}` : "";
            $("warning").classList.toggle("hidden", !r.warning);
            $("dry-ops").classList.toggle("hidden", !dry);
            if (dry) {
                $("dry-ops").innerHTML = `<h3>Operations (dry run, not signable)</h3><div class="ops-list">` + r.ops.map((op, i) =>
                    `<div class="op-item"><div class="op-num">${i + 1}</div><div class="op-desc">${D.describeOp(op)}</div></div>`).join("") + `</div>`;
            }
            renderDiag(r);
            renderPosition(state.mode === "mpa-mint" && r.isFeasible ? r.position : null);
        }

        // The account's margin position in the MPA now and after this mint (mint strategy only)
        function renderPosition(p) {
            $("position").classList.toggle("hidden", !p);
            if (!p) return;
            const col = (v) => (v ? [EE.amt(v.collateral, ID.BTS), EE.amt(v.debt, CFG.mpaId), `${v.cr.toFixed(3)}x`,
                v.callPrice ? v.callPrice.toFixed(2) : "—", v.headroomPct === null ? "—" : `+${v.headroomPct.toFixed(2)}%`] : ["—", "—", "—", "—", "—"]);
            const before = col(p.before), after = col(p.after);
            const labels = ["Collateral", `${CFG.mpaSymbol} debt`, "Collateral ratio", `Call price (BTS per ${CFG.mpaSymbol})`, "Price rise to margin call"];
            $("position-table").innerHTML = `<tr><th></th><th>Now</th><th>After</th></tr>` +
                labels.map((l, i) => `<tr><td>${l}</td><td>${D.esc(before[i])}</td><td>${D.esc(after[i])}</td></tr>`).join("");
            $("position-note").textContent = `Feed ${p.feedBtsPerMpa.toFixed(2)} BTS per ${CFG.mpaSymbol} (pool ${CFG.poolId}: ${p.poolBtsPerMpa.toFixed(2)}). ` +
                `Margin call at ${p.mcr.toFixed(2)}x; a call sells collateral back to the ${p.tcr.toFixed(2)}x target.`;
        }

        function renderDiag(r) {
            const m = r.metrics || {};
            const f = (v, id) => (v ? EE.amt(v, id) : "—");
            const cls = r.isFeasible ? "solvency-good" : "solvency-short";
            const box = (n, title, value, sub, c = "") =>
                `<div class="diag-box ${c}"><div class="diag-label">${n}. ${title}</div><div class="diag-val">${value}</div><div class="diag-sub">${sub}</div></div>`;
            const proceeds = m.swapProceeds || m.btsProceeds; // mint mode names it btsProceeds
            const net = m.netSurplus > 0n ? `+${EE.amt(m.netSurplus, ID.BTS)}` : m.netDeficit > 0n ? `−${EE.amt(m.netDeficit, ID.BTS)}` : "—";
            $("diag").innerHTML = r.metrics && m.borrowAmount !== undefined ? [
                box("01", "Collateral", f(m.collateralAmount, m.collateralAssetId), state.mode === "mpa-mint" ? ($("force-flash").checked ? `Flash fund ${m.fundLabel || m.fundId || "auto"}` : "Wallet BTS") : state.mode === "lp" ? "Held shares" : "Wallet BTS", cls),
                box("02", "Borrowed", f(m.borrowAmount, borrowId()), `Offer ${offer() ? offer().id : "—"}`),
                box("03", "Swap proceeds", proceeds ? `~${EE.amt(proceeds, ID.BTS)}` : "—", `Min ${f(m.minReceive, ID.BTS)}`),
                box("04", "Net BTS flow", net, m.totalWalletNeeded ? `Wallet needs ${EE.amt(m.totalWalletNeeded, ID.BTS)}` : "", cls)
            ].join("") : "";
        }

        // D.renderBalances labels assets from FC's registry, which doesn't know the HONEST assets
        function renderBalances() {
            const { balances, account } = D.session;
            $("balances").classList.toggle("hidden", !account);
            $("balance-grid").innerHTML = BALANCES.map((id) =>
                `<div class="stat-box"><span class="stat-label">${D.esc(EE.asset(id).symbol)}</span>
                 <span class="stat-value">${EE.fixed(balances[id] || 0n, id)}</span></div>`).join("");
        }

        async function update() {
            const gen = D.session.gen;
            const account = D.session.account;
            const [objs, calls] = await Promise.all([
                D.objects(EE.OBJECTS),
                account ? D.rpc.call("get_call_orders_by_account", [account.id, CFG.mpaId, 1]) : []
            ]);
            // The feed lives in the asset's bitasset data object, which OBJECTS can't name up front
            const mpa = objs[CFG.mpaId];
            if (mpa && mpa.bitasset_data_id) Object.assign(objs, await D.objects([mpa.bitasset_data_id]));
            if (gen !== D.session.gen) return;
            state.market = EE.marketFrom(objs);
            // get_call_orders_by_account starts at CFG.mpaId, so the first order may be another asset's
            const isMpa = (c) => c.call_price && [c.call_price.base.asset_id, c.call_price.quote.asset_id].includes(CFG.mpaId);
            state.callOrder = account ? (calls || []).find((c) => c.borrower === account.id && isMpa(c)) || null : null;
            renderMarket();
            renderBalances();
            run();
        }

        // ---------- controls ----------
        D.bindGroup(`#${prefix} [data-asset]`, (btn) => {
            state.useUsdc = btn.dataset.asset === "USDC";
            $("borrow").value = "";
            renderMarket();
            run();
        });
        D.bindGroup(`#${prefix} [data-mode]`, (card) => { state.mode = card.dataset.mode; run(); });
        for (const btn of root.querySelectorAll("[data-preset]")) {
            btn.addEventListener("click", () => {
                const o = offer();
                if (!o) return;
                setBorrow(btn.dataset.preset === "min" ? units(o.min_deal_amount) : units(o.current_balance) * Number(btn.dataset.preset));
            });
        }
        $("borrow").addEventListener("input", () => { $("borrow-slider").value = parseFloat($("borrow").value) || 0; run(); });
        $("borrow-slider").addEventListener("input", () => { $("borrow").value = parseFloat($("borrow-slider").value).toFixed(4); run(); });
        for (const id of ["cr", "budget", "slippage", "fund", "force-flash", "dry-run"]) $(id).addEventListener("input", run);
        $("btn-max").addEventListener("click", () => {
            const spendable = (D.session.balances[ID.BTS] || 0n) - window.MpaLpCascadeEngine.BTS_FEE_RESERVE;
            if (spendable <= 0n) return;
            $("budget").value = (Number(spendable) / 1e5).toFixed(5);
            run();
        });

        return { root, update, gen: null };
    }

    // ---------- the tab: a coin picker over one controller per coin ----------
    const ME = window.MpaEngine;
    const COIN_KEY = "dashboard.mpaCoin";
    // #links to the tabs this one replaced pick their coin (read before the shell rewrites the hash)
    const HASH_COIN = { eur: "eur", euro: "eur", biteur: "eur", "honest-usd": "honest-usd", honestusd: "honest-usd", "honest-xau": "honest-xau", honestxau: "honest-xau" };
    const coins = Object.fromEntries(ME.ORDER.map((key) => [key, coinPanel(key, ME.COINS[key])]));

    let active = HASH_COIN[location.hash.slice(1)] || null;
    if (!active) { try { active = localStorage.getItem(COIN_KEY); } catch (e) { /* storage unavailable */ } }
    if (!coins[active]) active = ME.ORDER[0];

    $picker().innerHTML = ME.ORDER.map((key) =>
        `<button type="button" class="asset-btn" data-coin="${key}">${D.esc(ME.CONFIGS[key].mpaSymbol)} · pool ${ME.CONFIGS[key].poolId}</button>`).join("");

    function $picker() { return document.getElementById("mpa-coins"); }

    // Runs the shown coin's update once per session load, like the shell does per tab
    async function update() {
        const coin = coins[active];
        if (coin.gen === D.session.gen) return;
        coin.gen = D.session.gen;
        try {
            await coin.update();
        } catch (e) {
            coin.gen = null; // retry next time
            throw e;
        }
    }

    function show(key) {
        active = key;
        try { localStorage.setItem(COIN_KEY, key); } catch (e) { /* per-viewer convenience only */ }
        for (const [k, c] of Object.entries(coins)) c.root.classList.toggle("hidden", k !== key);
        for (const btn of $picker().querySelectorAll("[data-coin]")) btn.classList.toggle("active", btn.dataset.coin === key);
    }

    D.bindGroup("#mpa-coins [data-coin]", (btn) => {
        show(btn.dataset.coin);
        update().catch((e) => console.error(e));
    });
    show(active);

    D.register("mpa", { update, offers: [FC.OFFER.USDT, FC.OFFER.USDC] });
})();
