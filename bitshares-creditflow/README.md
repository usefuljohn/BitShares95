# BitShares95 CreditFlow

A public dashboard for BitShares credit offers: how much USD credit the monitored
offers hold, how much is lent out, and the collateral behind the open deals. All of
it is read live from chain; nothing here is private and nothing is written.

| File | Description |
| :--- | :--- |
| `index.html` | TVL & collateral dashboard: Total USD Credit, taken vs. available, collateral ratios. |
| `offers.html` | Offers detail: every monitored credit offer with its deals and valuation. |
| `creditflow-engine.js` | The shared valuation engine (browser `window.CreditFlowEngine`, Node `require()`). |

Tracked offers: IOB.XRP (`1.21.670`) and BTWTY.BTC (`1.21.689`) from `gringotts-wizarding-bank`,
and BTS (`1.21.593`) from `bit20`. `index.html` has its own copy of the list and
of the valuation code, so change it together with `creditflow-engine.js`.

USD values start from BTS, priced at the median feed of HONEST.USD (`2.4.294`, read by
`PoolMath.btsUsdFromFeed` in `../shared/pool-math.js`, which Pools Tracker and LP PPS also use). IOB.XRP, BTWTY.BTC and
collateral are priced in BTS through their pools, then converted. Nothing is priced through
XBTSX.USDT or XBTSX.USDC, which were over-issued in the December 2026 XBTS exploit. If the feed
lapses, values show as unpriced.

Inside the BitShares95 desktop the pages use the desktop's node connection
(`../shared/b95-bridge.js`); opened on their own they connect to a public node
themselves (api.bts.mobi first).

```javascript
// Node 22+
const engine = require('./creditflow-engine.js');
const live = engine.totalsRecord(await engine.fetchCreditSnapshot());  // { credit, taken, avail, node, unpriced, missing }
engine.disconnect();
```
