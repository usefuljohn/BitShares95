/*
 * Twentix panel: TWENTIX cascades through engines/twentix.js. Re-simulates on every control change.
 */
(function () {
    "use strict";
    const D = window.Dashboard;
    const TE = window.TwentixEngine;
    const { ID } = FC;
    const $ = D.scope("twentix");

    const state = { market: null, mode: "lp", gen: null };
    const output = D.bundle($("bundle"), {
        appName: "FlashCascade Twentix",
        filename: () => `twentix_cascade_${D.session.account.id}_${Date.now()}.json`
    });

    const BALANCES = [ID.TWENTIX, ID.USDC, ID.LP_TWENTIX_USDC, ID.BTS];

    function renderMarket() {
        const s = TE.snapshot(state.market);
        $("pool-rate").textContent = `${s.rate.toFixed(4)} USDC / TWENTIX`;
        $("offer-capacity").textContent = FC.amt(s.capacity, ID.USDC);
        $("offer-lp-ratio").textContent = s.lpRatio;
        $("offer-twx-ratio").textContent = s.twxRatio;
    }

    function run() {
        const { account, balances } = D.session;
        const heldLp = (balances[ID.LP_TWENTIX_USDC] || 0n) > 0n;
        $("hint-bootstrap").textContent = heldLp
            ? "Pledging held TWENTIX.XUSDCLP. Check to mint new shares from held TWENTIX + USDC instead."
            : "No TWENTIX.XUSDCLP held: new shares are minted from held TWENTIX + USDC.";
        if (!account || !state.market) return D.showSim($, output, null);
        const r = TE.simulate(state.market, {
            account: account.id,
            balances,
            mode: state.mode,
            forceBootstrap: $("force-bootstrap").checked,
            requestedBorrow: FC.parseAmount($("swap-cap").value, 6, 40)
        });
        D.showSim($, output, r);
    }

    async function update() {
        const gen = D.session.gen;
        const objs = await D.objects(TE.OBJECTS);
        if (gen !== D.session.gen) return;
        if (!objs[FC.OFFER.USDC] || !objs[FC.POOL.TWENTIX_USDC]) throw new Error("Could not fetch the USDC offer or TWENTIX/USDC pool");
        state.market = TE.marketFrom(objs);
        // A newly loaded account mints LP shares by default when it holds none
        if (D.session.account && state.gen !== gen) {
            $("force-bootstrap").checked = !((D.session.balances[ID.LP_TWENTIX_USDC] || 0n) > 0n);
        }
        state.gen = gen;
        renderMarket();
        D.renderBalances($, BALANCES);
        run();
    }

    // ---------- controls ----------
    D.bindGroup("#panel-twentix [data-mode]", (card) => {
        state.mode = card.dataset.mode;
        run();
    });
    $("force-bootstrap").addEventListener("change", run);
    $("swap-cap").addEventListener("input", run);

    D.register("twentix", { update, offers: [FC.OFFER.USDC] });
})();
