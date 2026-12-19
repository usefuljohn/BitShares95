# BitShares DEX Pool Statistics & Tx Generator (`cli-lite`)

A lean, zero-dependency, **single-file** dashboard and transaction generator for BitShares DEX liquidity pools.

---

## Running it

Part of the BitShares Workstation desktop: open it from the desktop icon or app menu. It reads
the chain through the desktop's node connection and fills in the logged-in account
(`../shared/b95-bridge.js`). Opened on its own (Pop-out, or `index.html` as a file),
the bridge connects to a public node itself.

Transactions are saved as BeetVault requests (`../shared/beetvault.js`): upload the
file on BeetVault's Local JSON file page and sign there. BeetVault fills in fees and
the reference block.

---

## 🚀 Features

1. **Headline BTS / BTC Price**:
   - Live price in satoshis derived from reference pool `1.19.58` (BTS / XBTSX.BTC).
2. **20 Monitored Liquidity Pools**:
   - **BTC Pools** (16 pairs: BTS/BTC, EOS, ETH, DOGE, HIVE, USDT, XRP, TWENTIX, etc.).
   - **Other Pools** (BTS/TWENTIX, TWENTIX/XRP, BTS/CNY, BTS/USD).
   - **All Pools** combined view.
   - **BTC Compare**: the two BTS / BTC pools side by side, `1.19.58` (BTS / XBTSX.BTC) and
     `1.19.539` (BTS / BTWTY.BTC): reserves, sats/BTS and BTS/BTC, BTC depth, LP share USD, the
     capitalization-weighted sats/BTS average, and the BTWTY.BTC / XBTSX.BTC spread (within ±0.25%
     it reads as parity; it is a raw price gap, so pool and market fees on both legs come off any
     arbitrage). Each pool card opens the swap or deposit builder. This tab replaced the separate
     BTC Lite app.
3. **Advanced DEX Metrics**:
   - **BTC Value Depth**: `2 × balance_BTC`.
   - **Total BTC Value Staked**: Sum of depths across all BTC pools.
   - **LP Share Value (USD)**: Derived through reference pools `1.19.48` (BTS/USDT) and `1.19.58` (BTS/BTC).
     A pool with a BTS leg is valued from that leg, so BTWTY.BTC isn't assumed to trade at XBTSX.BTC's price.
   - Multi-column sorting (Depth, Name, Price, LP USD value) and search filter.
4. **BeetVault Request Output**:
   - Click **Tx JSON ⚡** on any pool row to open the interactive builder.
   - Builds a BeetVault request (account name or ID) for:
     - **Op 63 (`liquidity_pool_exchange`)**: AMM swap with slippage protection.
     - **Op 61 (`liquidity_pool_deposit`)**: Proportional LP deposit.
   - One-click **Copy JSON** and **Download JSON**.
5. **Table Data Export**:
   - Export live table metrics as JSON for bots or CLI consumption.

---

## 📁 Repository Structure

```
cli-lite/
├── index.html    # Standalone single-file app (HTML + CSS + JS)
├── README.md     # Documentation & usage guide
└── LICENSE       # MIT License
```


---

## 📜 License

MIT License.
