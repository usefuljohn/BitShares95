/*
 * Markets engine: the SameT flash funds every tab draws on, in the order the tabs try them, as rows for
 * the read-only Flash Funds tab (id `markets`). Credit offers were dropped from this tab on 2026-12-19; each tab shows its
 * own offer.
 *
 * rows(objects) is pure: chain objects keyed by id in, display-ready rows out.
 *
 * Browser: exposes window.MarketsEngine. Node: module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("../lib/core.js"));
    else root.MarketsEngine = factory(root.FC);
})(typeof self !== "undefined" ? self : this, function (FC) {
    "use strict";

    const { FLASH_FUNDS, FEE_RATE_DENOM, big } = FC;

    const OBJECTS = FLASH_FUNDS.map((f) => f.id);

    // Percent from a fee rate in GRAPHENE_FEE_RATE_DENOM units (1,000,000 = 100%)
    const feePct = (rate) => (Number(rate) / Number(FEE_RATE_DENOM)) * 100;

    function rows(objects) {
        const usable = FC.flashFundsFrom(objects);
        const funds = FLASH_FUNDS.map((spec) => {
            const f = objects[spec.id];
            if (!f) return { id: spec.id, label: spec.label, own: !!spec.own, missing: true };
            const pick = usable.findIndex((u) => u.id === spec.id);
            const isBts = f.asset_type === FC.ID.BTS;
            return {
                id: spec.id, label: spec.label, own: !!spec.own,
                assetId: f.asset_type,
                balance: big(f.balance),
                unpaid: big(f.unpaid_amount),
                cap: pick >= 0 ? usable[pick].cap : 0n,
                maxBts: spec.max_bts == null ? null : BigInt(spec.max_bts) * 100000n,
                feePpm: Number(f.fee_rate),
                feePct: feePct(f.fee_rate),
                rank: pick >= 0 ? pick + 1 : null, // order the tabs try it in
                why: pick >= 0 ? null : !isBts ? "not a BTS fund" : "empty"
            };
        });

        return { funds };
    }

    return { OBJECTS, rows };
});
