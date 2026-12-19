/*
 * MPA engine: the smartcoins the MPA tab mints, each a config over the generic mint -> pool deposit ->
 * credit borrow -> swap engine in lib/mpa-lp-cascade.js.
 *
 *   eur         bitEUR      1.3.120   pool 1.19.59  (DEFI.BTSEUR 1.3.5935)      replaces the EUR tab
 *   honest-usd  HONEST.USD  1.3.5649  pool 1.19.43  (HONEST.USDBTSMM 1.3.5901)  replaces the HONEST.USD tab
 *   honest-xau  HONEST.XAU  1.3.5651  pool 1.19.523 (HONEST.XAU2BTS 1.3.6608)   replaces the HONEST.XAU tab
 *
 * Every coin borrows USDT from 1.21.542 or USDC from 1.21.533 against its LP shares.
 *
 * UMD module: Browser exposes window.MpaEngine. Node exposes module.exports.
 */
(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = factory(require("../lib/core.js"), require("../lib/mpa-lp-cascade.js"));
    } else {
        root.MpaEngine = factory(root.FC, root.MpaLpCascadeEngine);
    }
})(typeof self !== "undefined" ? self : this, function (FC, MpaCascade) {
    "use strict";

    if (!FC) throw new Error("MpaEngine requires lib/core.js");
    if (!MpaCascade) throw new Error("MpaEngine requires lib/mpa-lp-cascade.js");
    const { ID, POOL } = FC;

    const CONFIGS = {
        eur: {
            appName: "bitEUR Cascade",
            poolId: POOL.BTS_EUR,      // 1.19.59
            lpId: ID.LP_BTS_EUR,       // 1.3.5935
            lpSymbol: "DEFI.BTSEUR",
            lpShort: "DEFI.BTSEUR",
            lpPrecision: 4,
            mpaId: ID.BITEUR,          // 1.3.120
            mpaSymbol: "bitEUR",
            mpaShort: "bitEUR",
            mpaPrecision: 4,
            defaultCr: 1700,           // 1.70x
            tcr: 1750,                 // 1.75x, as Bob's Gear 3 sets it
            icrBuffer: 50,             // +0.05x above ICR (1.60x)
            minDebtUnits: 10000n,      // 1 bitEUR
            impactWarnBps: 500,        // 5.00%
            mockLpPerUsdt: null,       // listed on 1.21.542 and 1.21.533 (7.45 shares per 1 USDT/USDC, 2026-11-17)
            theme: null
        },
        "honest-usd": {
            appName: "HONEST.USD Cascade",
            poolId: POOL.BTS_HONEST_USD, // 1.19.43
            lpId: ID.LP_HONEST_USD,      // 1.3.5901
            lpSymbol: "HONEST.USDBTSMM",
            lpShort: "USDBTSMM",
            lpPrecision: 6,
            mpaId: ID.HONEST_USD,        // 1.3.5649
            mpaSymbol: "HONEST.USD",
            mpaShort: "HONEST.USD",      // full symbol: a bare "USD" reads like a stablecoin
            mpaPrecision: 4,
            defaultCr: 1600,             // 1.60x
            tcr: 1650,                   // 1.65x
            icrBuffer: 50,               // +0.05x above ICR (1.40x)
            minDebtUnits: 1000n,         // 0.1000 USD
            impactWarnBps: 500,          // 5.00%
            mockLpPerUsdt: 7000000n,     // dry run if unlisted: 7.0 LP per 1 USDT/USDC
            theme: "honest-usd-theme"
        },
        "honest-xau": {
            appName: "HONEST.XAU Cascade",
            poolId: POOL.BTS_HONEST_XAU, // 1.19.523
            lpId: ID.LP_HONEST_XAU,      // 1.3.6608
            lpSymbol: "HONEST.XAU2BTS",
            lpShort: "XAU2BTS",
            lpPrecision: 0,
            mpaId: ID.HONEST_XAU,        // 1.3.5651
            mpaSymbol: "HONEST.XAU",
            mpaShort: "HONEST.XAU",      // full symbol: a bare "XAU" reads like a stablecoin
            mpaPrecision: 8,
            defaultCr: 1600,
            tcr: 1650,
            icrBuffer: 50,
            minDebtUnits: 1000n,         // 0.00001000 XAU
            impactWarnBps: 300,          // 3.00%: pool 1.19.523 is shallow
            mockLpPerUsdt: 3000000n,     // dry run if unlisted: ~50% LTV, 3,000,000 shares (precision 0) per 1 USDT
            theme: "honest-xau-theme"
        }
    };

    // Tab order of the coin picker
    const ORDER = ["eur", "honest-usd", "honest-xau"];

    const COINS = {};
    for (const key of ORDER) {
        const CONFIG = CONFIGS[key];
        COINS[key] = Object.assign({}, MpaCascade.createEngine(CONFIG), { CONFIG, key });
    }

    return { ORDER, CONFIGS, COINS };
});
