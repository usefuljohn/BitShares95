# BitShares95 CreditFlow

A public dashboard for BitShares credit offers: how much USD credit the monitored
offers hold, how much is lent out, and the collateral behind the open deals. All of
it is read live from chain; nothing here is private and nothing is written.

| File | Description |
| :--- | :--- |
| `index.html` | TVL & collateral dashboard: Total USD Credit, taken vs. available, gears, collateral ratios. |
| `offers.html` | Offers detail: every monitored credit offer with its deals and valuation. |
| `creditflow-engine.js` | The shared valuation engine (browser `window.CreditFlowEngine`, Node `require()`). |

Inside the BitShares Workstation desktop the pages use the desktop's node connection
(`../shared/b95-bridge.js`); opened on their own they connect to a public node
themselves (api.bts.mobi first).

```javascript
// Node 22+
const engine = require('./creditflow-engine.js');
const live = engine.totalsRecord(await engine.fetchCreditSnapshot());  // { credit, taken, avail, node, unpriced, missing }
engine.disconnect();
```
