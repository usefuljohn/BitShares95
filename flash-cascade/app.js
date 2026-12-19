/*
 * Dashboard shell: one node connection, one account session and one chain-object cache shared by
 * every panel, plus the rendering helpers the panels have in common (operation list, signing bundle).
 *
 * Panels (panels/*.js) call Dashboard.register(id, { update }). update() runs when the panel is
 * shown and the session changed since its last run (account loaded, Refresh clicked).
 *
 * Browser only: exposes window.Dashboard.
 */
(function () {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const LAST_ACCOUNT_KEY = "dashboard.lastAccount";
    const DEFAULT_TAB = "xrp";
    // Tab ids from before a rename or merge, so old #links still open the right tab (panels/mpa.js
    // also reads them to pick the coin)
    const MPA_TAB = "mpa";
    const TAB_ALIASES = { eur: MPA_TAB, euro: MPA_TAB, biteur: MPA_TAB, "honest-usd": MPA_TAB, honestusd: MPA_TAB, "honest-xau": MPA_TAB, honestxau: MPA_TAB };

    const rpc = new window.Chain.RPC(FC.NODES, setStatus);

    // Everything chain-derived lives here and is replaced on (re)load; gen identifies the load.
    const session = {
        gen: 0,
        account: null,
        balances: {},     // asset id -> BigInt
        deals: [],        // the account's credit deals
        chainTime: null,  // head block time at load
        loadedAt: 0,      // Date.now() at load
        cache: {},        // object id -> Promise<object|null>
        resolved: {}      // object id -> object, once fetched
    };
    const panels = {};
    let activeTab = null;
    const SHOW_INACTIVE_KEY = "dashboard.showInactiveTabs";
    let showInactive = false;
    try { showInactive = localStorage.getItem(SHOW_INACTIVE_KEY) === "1"; } catch (e) { /* storage unavailable */ }

    // ---------- chain data ----------
    // Chain objects keyed by id, fetching only ids not already cached for this session (one batch).
    async function objects(ids) {
        const { cache, resolved } = session;
        const missing = ids.filter((id) => !(id in cache));
        if (missing.length) {
            const batch = rpc.getObjects(missing);
            missing.forEach((id, i) => {
                cache[id] = batch.then((list) => (resolved[id] = list[i]), (e) => {
                    delete cache[id];
                    throw e;
                });
            });
        }
        const values = await Promise.all(ids.map((id) => cache[id]));
        return Object.fromEntries(ids.map((id, i) => [id, values[i]]));
    }

    // Current chain time, from the head block time at load plus the local time elapsed since.
    async function chainNow() {
        if (!session.chainTime) {
            const dgp = await rpc.call("get_dynamic_global_properties", []);
            session.chainTime = FC.parseChainTime(dgp.time);
            session.loadedAt = Date.now();
        }
        return new Date(session.chainTime.getTime() + Date.now() - session.loadedAt);
    }

    // chainNow() without the fetch: falls back to local time before the first load
    function chainNowSync() {
        return session.chainTime ? new Date(session.chainTime.getTime() + Date.now() - session.loadedAt) : new Date();
    }

    // Registry entry, or the fetched asset object for assets outside the registry.
    function asset(id) {
        if (FC.ASSETS[id]) return FC.ASSETS[id];
        const a = session.resolved[id];
        return a ? { symbol: a.symbol, precision: a.precision } : FC.asset(id);
    }

    // ---------- formatting ----------
    function esc(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    }

    function fmtNum(amount, precision) {
        const value = Number(amount) / 10 ** precision;
        return value.toLocaleString("en-US", {
            minimumFractionDigits: precision > 2 ? 0 : 2,
            maximumFractionDigits: precision >= 6 ? 6 : precision > 2 ? 4 : 2
        });
    }

    const fmt = (amount, id) => `${fmtNum(amount, asset(id).precision)} ${asset(id).symbol}`;

    const OP_DESC = {
        3: (b, a) => `Update call order: delta debt ${a("delta_debt")}, delta collateral ${a("delta_collateral")}` + (b.extensions && b.extensions.target_collateral_ratio ? ` (target ratio ${(b.extensions.target_collateral_ratio / 1000).toFixed(2)}x)` : ""),
        61: (b, a) => `Deposit ${a("amount_a")} + ${a("amount_b")} into pool <code>${esc(b.pool)}</code>`,
        63: (b, a) => `Swap ${a("amount_to_sell")} → min ${a("min_to_receive")} via pool <code>${esc(b.pool)}</code>`,
        67: (b, a) => `Flash borrow ${a("borrow_amount")} from fund <code>${esc(b.fund_id)}</code>`,
        68: (b, a) => `Flash repay ${a("repay_amount")} + fee ${a("fund_fee")} to fund <code>${esc(b.fund_id)}</code>`,
        72: (b, a) => `Borrow ${a("borrow_amount")} from offer <code>${esc(b.offer_id)}</code> (pledge ${a("collateral")})`,
        73: (b, a) => `Repay deal <code>${esc(b.deal_id)}</code> with ${a("repay_amount")} + fee ${a("credit_fee")}`
    };

    function describeOp(op) {
        const [code, body] = op, amt = (k) => `<code>${esc(fmt(BigInt(body[k].amount), body[k].asset_id))}</code>`;
        const name = `<strong>${FC.OP_NAMES[code] || `Op ${code}`}</strong>`, desc = OP_DESC[code];
        return desc ? `${name}: ${desc(body, amt)}` : name;
    }

    /*
     * Operation list, BeetVault JSON buttons and payload viewer, rendered into `container`.
     * show(ops) builds the signing request; filename() names the downloaded JSON.
     */
    function bundle(container, { appName, filename }) {
        container.innerHTML = `
            <h3>Operations</h3>
            <div class="ops-list" data-ops></div>
            <div class="action-bar">
                <button type="button" class="btn-orange" data-deeplink disabled>⚡ Sign in Beet</button>
                <button type="button" class="btn-secondary" data-download disabled>💾 Download JSON</button>
                <button type="button" class="btn-secondary" data-copy disabled>📋 Copy JSON</button>
            </div>
            <div class="remedy-banner remedy-info hidden" data-status></div>
            <div class="remedy-banner remedy-info">⚡ <strong>Sign in Beet</strong> sends the transaction directly to your Beet wallet via deeplink. Or <strong>Download JSON</strong> to sign via BeetVault's Local JSON file page.</div>
            <details class="advanced-accordion">
                <summary class="advanced-summary">Transaction payload</summary>
                <pre class="json-viewer"><code data-json>{}</code></pre>
            </details>`;
        const q = (attr) => container.querySelector(`[data-${attr}]`);
        let request = null, built = null; // built: the operations `request` carries
        let seq = 0;

        // Each hand-off gets its own request id and expiration, so a retry (the wallet declined, or the
        // same plan signed twice) is never the exact request or transaction the wallet already saw
        let sent = false;
        function fresh() {
            if (!request) return null;
            if (sent) {
                request = BeetVault.buildRequest(built, { appName, expiration: BeetVault.expirationFrom(chainNowSync()) });
                q("json").textContent = JSON.stringify(request, null, 2);
            }
            return request;
        }
        // After a hand-off the plan was built from chain state the transaction is about to change (pool
        // reserves, offer balance, wallet balances), so watch for it and rebuild from fresh data
        function handedOff() {
            sent = true;
            q("status").classList.remove("hidden");
            q("status").textContent = "Sent to the wallet. Watching the account: once the transaction confirms, this page reloads chain data and rebuilds the plan, so the next one is signed against the new pool and balances.";
            watchForChange();
        }

        q("deeplink").addEventListener("click", () => {
            if (!fresh() || !BeetVault.launchDeeplink(request)) return;
            if (window.B95) B95.notify("Beet Deeplink Sent", `Opening ${BeetVault.getWalletScheme()}:// to sign ${appName}...`);
            handedOff();
        });
        q("download").addEventListener("click", () => fresh() && BeetVault.downloadRequest(request, filename()) && handedOff());
        q("copy").addEventListener("click", () => {
            if (!fresh()) return;
            navigator.clipboard.writeText(BeetVault.requestJson(request)).then(
                () => { q("copy").textContent = "Copied"; handedOff(); },
                () => { q("copy").textContent = "Copy failed"; }
            ).then(() => setTimeout(() => { q("copy").textContent = "Copy JSON"; }, 2000));
        });

        return {
            async show(ops) {
                const run = ++seq;
                request = null;
                sent = false;
                q("status").classList.add("hidden");
                for (const a of ["deeplink", "download", "copy"]) q(a).disabled = true;
                q("ops").innerHTML = ops.map((op, i) =>
                    `<div class="op-item"><div class="op-num">${i + 1}</div><div class="op-desc">${describeOp(op)}</div></div>`).join("");
                q("json").textContent = "Building...";
                const expiration = BeetVault.expirationFrom(await chainNow().catch(() => new Date()));
                if (run !== seq) return null; // superseded while waiting
                request = BeetVault.buildRequest(ops, { appName, expiration });
                built = ops;
                q("json").textContent = JSON.stringify(request, null, 2);
                q("deeplink").disabled = false;
                q("download").disabled = false;
                q("copy").disabled = false;
                return request;
            }
        };
    }

    function renderBalances(s$, ids) {
        const { balances, account } = session;
        s$("balances").classList.toggle("hidden", !account);
        s$("balance-grid").innerHTML = ids.map((id) =>
            `<div class="stat-box"><span class="stat-label">${esc(FC.asset(id).symbol)}</span>
             <span class="stat-value">${FC.fixed(balances[id] || 0n, id)}</span></div>`).join("");
    }

    function showSim(s$, output, r) {
        if (!r) {
            s$("badge").textContent = "Awaiting account";
            s$("results").classList.add("hidden");
            s$("placeholder").classList.remove("hidden");
            return;
        }
        s$("badge").textContent = r.badge;
        s$("placeholder").classList.add("hidden");
        s$("results").classList.remove("hidden");
        s$("summary").innerHTML = r.summary || (r.error ? `<p class="rf-bad">⚠️ ${esc(r.error)}</p>` : "");
        // A dry run (offer can't lend now) lists its operations but can't be signed: the chain would reject it
        const dry = !!(r.dryRun && r.ops);
        if (dry) {
            s$("summary").innerHTML += `<div class="remedy-banner remedy-warn">🧪 <span><strong>Dry run:</strong> ${esc(r.dryRunReason || "the offer can't lend now")}. ` +
                `These operations show what would be signed once it can; they can't be signed now.</span></div>` +
                `<h3>Operations (dry run, not signable)</h3><div class="ops-list">` + r.ops.map((op, i) =>
                `<div class="op-item"><div class="op-num">${i + 1}</div><div class="op-desc">${describeOp(op)}</div></div>`).join("") + `</div>`;
        }
        s$("bundle").classList.toggle("hidden", !r.ops || dry);
        if (r.ops && !dry) output.show(r.ops);
    }

    function bindGroup(selector, onPick) {
        const els = [...document.querySelectorAll(selector)];
        for (const el of els) {
            el.addEventListener("click", () => {
                for (const o of els) o.classList.toggle("active", o === el);
                onPick(el);
            });
        }
    }

    // ---------- shell ----------
    function setStatus(connected, url) {
        $("status-dot").classList.toggle("connected", connected);
        // Called from the RPC constructor in desktop mode, so this can't read `rpc` yet
        const desktop = !!(window.B95 && window.B95.embedded);
        $("status-text").textContent = connected
            ? `${desktop ? "DESKTOP NODE" : "CONNECTED"}: ${url ? new URL(url).host : "online"}`
            : desktop ? "DESKTOP NODE OFFLINE" : "DISCONNECTED";
    }

    function setBusy(on) {
        $("btn-load").disabled = on;
        $("btn-refresh").disabled = on;
        $("btn-load").textContent = on ? "Loading..." : "Load";
    }

    function showError(message) {
        $("shell-error").textContent = message ? `⚠️ ${message}` : "";
        $("shell-error").classList.toggle("hidden", !message);
    }

    function renderAccount() {
        const { account, deals, chainTime } = session;
        $("account-summary").classList.toggle("hidden", !account);
        if (account) {
            $("account-summary").textContent = `${account.name} · ${account.id} · ${deals.length} credit deal${deals.length === 1 ? "" : "s"} · chain time ${chainTime.toISOString().slice(0, 16).replace("T", " ")} UTC`;
        }
        const badge = $("tab-badge-refinance");
        badge.textContent = String(deals.length);
        badge.classList.toggle("hidden", !deals.length);
    }

    // Runs the active panel's update if the session changed since its last run.
    async function render(force) {
        const panel = panels[activeTab];
        if (!panel || (!force && panel.gen === session.gen)) return;
        panel.gen = session.gen;
        try {
            await panel.update();
            showError(null);
        } catch (e) {
            console.error(e);
            panel.gen = null; // retry on next show
            showError(e.message || String(e));
        }
    }

    /*
     * Tab pruning: a panel that registered `offers` (the credit offers it borrows from) is inactive when
     * none of them can lend now (disabled, auto-disabled, empty or below its minimum deal). Inactive tabs
     * hide behind the "+N inactive" toggle and come back by themselves once an offer can lend again.
     */
    async function refreshTabActivity() {
        const ids = [...new Set(Object.values(panels).flatMap((p) => p.offers || []))];
        if (!ids.length) return;
        const gen = session.gen;
        let objs, now;
        try {
            [objs, now] = await Promise.all([objects(ids), chainNow()]);
        } catch (e) {
            return; // keep the tabs as they are; the panels report their own errors
        }
        if (gen !== session.gen) return;
        for (const panel of Object.values(panels)) {
            if (!panel.offers || !panel.offers.length) { panel.inactive = null; continue; }
            const reasons = panel.offers.map((id) => [id, FC.offerInactiveReason(objs[id], now, true)]);
            panel.inactive = reasons.every(([, why]) => why) ? reasons.map(([id, why]) => `${id} ${why}`).join(", ") : null;
        }
        renderTabs();
    }

    function renderTabs() {
        let hidden = 0;
        for (const btn of document.querySelectorAll("[data-tab]")) {
            const panel = panels[btn.dataset.tab];
            const inactive = !!(panel && panel.inactive);
            const pinned = !!(panel && panel.pinned);
            btn.classList.toggle("nav-inactive", inactive && !pinned);
            btn.title = inactive
                ? (pinned ? `Offer inactive (${panel.inactive}) — dry run available` : `No offer can lend: ${panel.inactive}`)
                : "";
            const hide = inactive && !pinned && !showInactive && btn.dataset.tab !== activeTab;
            btn.classList.toggle("hidden", hide);
            if (hide) hidden++;
        }
        const inactiveCount = Object.values(panels).filter((p) => p.inactive && !p.pinned).length;
        const toggle = $("tab-inactive-toggle");
        toggle.classList.toggle("hidden", !inactiveCount);
        toggle.textContent = showInactive ? "Hide inactive" : `+${hidden} inactive`;
        toggle.title = showInactive ? "Hide tabs whose offers can't lend" : "Show tabs whose offers can't lend right now";
        if (!showInactive && !hidden) toggle.classList.add("hidden");
    }

    function showTab(tab) {
        tab = TAB_ALIASES[tab] || tab;
        activeTab = panels[tab] ? tab : DEFAULT_TAB;
        for (const btn of document.querySelectorAll("[data-tab]")) {
            btn.setAttribute("aria-selected", String(btn.dataset.tab === activeTab));
        }
        for (const el of document.querySelectorAll("[data-panel]")) {
            el.classList.toggle("hidden", el.dataset.panel !== activeTab);
        }
        history.replaceState(null, "", `${location.search}#${activeTab}`);
        renderTabs();
        render(false);
    }

    function resetSession(fields) {
        Object.assign(session, { cache: {}, resolved: {}, chainTime: null, loadedAt: 0 }, fields, { gen: session.gen + 1 });
    }

    // The latest load wins: an earlier one still in flight (e.g. the last account used, then the
    // desktop login arrives) is dropped when it finishes.
    let loadSeq = 0;

    async function loadAccount(nameOrId) {
        const run = ++loadSeq;
        setBusy(true);
        showError(null);
        try {
            const account = await rpc.getAccount(nameOrId);
            const [balancesRaw, dgp, deals] = await Promise.all([
                rpc.call("get_account_balances", [account.id, []]),
                rpc.call("get_dynamic_global_properties", []),
                rpc.getCreditDeals(account.id)
            ]);
            if (run !== loadSeq) return;
            const balances = {};
            for (const b of balancesRaw) balances[b.asset_id] = BigInt(b.amount);
            resetSession({ account, balances, deals, chainTime: FC.parseChainTime(dgp.time), loadedAt: Date.now() });
            // Charge pool swaps the market fees the chain charges today, not the registry's snapshot
            try {
                const changed = FC.applyAssetOptions(await objects(Object.keys(FC.ASSETS)));
                if (changed.length) console.info(`Market fee settings refreshed from chain for ${changed.join(", ")}`);
            } catch (e) {
                console.warn("Could not refresh market fee settings; using the registry's", e);
            }
            if (run !== loadSeq) return;
            try { localStorage.setItem(LAST_ACCOUNT_KEY, account.name); } catch (e) { /* storage unavailable */ }
            history.replaceState(null, "", `?account=${encodeURIComponent(account.name)}#${activeTab}`);
            renderAccount();
            refreshTabActivity();
            await render(true);
        } catch (e) {
            console.error(e);
            if (run === loadSeq) showError(e.message || String(e));
        } finally {
            if (run === loadSeq) setBusy(false);
        }
    }

    function refresh() {
        if (session.account) return loadAccount(session.account.name);
        resetSession({});
        refreshTabActivity();
        return render(true);
    }

    // After a transaction is handed to the wallet: reload the session once the account's balances
    // change (it confirmed), or after BeetVault's timeout regardless (declined, or still pending), so
    // every panel rebuilds from current chain state. A new account load or Refresh supersedes it.
    function watchForChange() {
        const gen = session.gen, account = session.account;
        if (!account) return;
        BeetVault.watchAfterSend({
            read: () => rpc.call("get_account_balances", [account.id, []]).then(BeetVault.balancesKey),
            onSettled: () => { if (gen === session.gen) refresh(); }
        });
    }

    function register(id, panel) {
        panels[id] = Object.assign(panel, { gen: null, inactive: null });
    }

    document.addEventListener("DOMContentLoaded", () => {
        for (const btn of document.querySelectorAll("[data-tab]")) {
            btn.addEventListener("click", () => showTab(btn.dataset.tab));
        }
        $("account-form").addEventListener("submit", (e) => {
            e.preventDefault();
            const name = $("account-input").value.trim();
            if (name) loadAccount(name);
        });
        $("btn-refresh").addEventListener("click", refresh);
        $("tab-inactive-toggle").addEventListener("click", () => {
            showInactive = !showInactive;
            try { localStorage.setItem(SHOW_INACTIVE_KEY, showInactive ? "1" : "0"); } catch (e) { /* per-viewer convenience only */ }
            renderTabs();
        });

        // ?account=<name or id> loads that account; otherwise the last one used here
        let initial = (new URLSearchParams(location.search).get("account") || "").trim();
        if (!initial) {
            try { initial = localStorage.getItem(LAST_ACCOUNT_KEY) || ""; } catch (e) { /* storage unavailable */ }
        }
        $("account-input").value = initial;
        rpc.connect().then(() => { if (!session.account) refreshTabActivity(); }, () => {});
        showTab(location.hash.slice(1));
        const embedded = !!(window.B95 && window.B95.embedded);
        const fromUrl = new URLSearchParams(location.search).has("account");
        // Inside the desktop, give its login a moment to arrive so the last account used here
        // isn't loaded only to be replaced
        const fallbackLoad = initial ? setTimeout(() => loadAccount(initial), embedded && !fromUrl ? 600 : 0) : null;

        // Inside the BitShares Workstation desktop, logging in there loads that account (typing another
        // one here still works until the desktop login changes again)
        if (embedded) {
            let desktopAccount = null;
            window.B95.onContext(({ account }) => {
                if (!account || account.name === desktopAccount) return;
                desktopAccount = account.name;
                if (!fromUrl) clearTimeout(fallbackLoad);
                if (session.account && session.account.name === account.name) return;
                $("account-input").value = account.name;
                loadAccount(account.name);
            });
        }
    });

    window.Dashboard = { register, rpc, session, objects, chainNow, asset, esc, fmt, fmtNum, describeOp, bundle, scope: (prefix) => (id) => $(`${prefix}-${id}`), renderBalances, showSim, bindGroup };
})();
