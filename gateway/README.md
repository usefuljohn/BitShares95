# ioBanker Gateway (XRP & XLM)

A lean BitShares95 desktop application that provides users with their static ioBanker deposit addresses and unique account Destination Tags / Memos for bridging **Ripple (XRP)** and **Stellar Lumens (XLM)** onto the BitShares blockchain as **IOB.XRP** and **IOB.XLM**.

---

## How It Works

ioBanker uses shared static deposit addresses for XRP and XLM. Incoming transfers are matched and credited to the user's BitShares account using a numeric Destination Tag (for XRP) or Memo (for XLM).

The numeric tag is simply the BitShares account object ID (`1.2.X`) with the `"1.2."` prefix dropped:
- **BitShares Account ID** (example): `1.2.123456`
- **Destination Tag / Memo**: `123456`

### Gateway Addresses

| Currency | Network | Static Address | Tag / Memo | Minted BitShares Asset |
|:---|:---|:---|:---|:---|
| **XRP** | XRP Ledger (XRPL) | `rDce39TBzszQJx2sshLy5jPXV3F9nEaQ9Y` | Destination Tag: `<account_id_number>` | `IOB.XRP` (`1.3.5537`) |
| **XLM** | Stellar Network | `GCYDZS45X25IKBOOV7PJNYKH5RNGVGSDUH4TTYGXHFBBQMVHG7GVUHMH` | Memo / Memo ID: `<account_id_number>` | `IOB.XLM` (`1.3.6444`) |

---

## Features

1. **Auto-Account Sync**: Integrates with `../shared/b95-bridge.js` to automatically retrieve the logged-in BitShares account from the desktop environment.
2. **One-Click Copy**: Convenient copy buttons for addresses and generated tags with visual confirmation and desktop notification feedback.
3. **Safety Guardrails**: Disables tag copying if no account is selected to prevent accidental un-tagged deposits.
4. **Live On-Chain Balances**: Queries the connected BitShares node for the user's `IOB.XRP` and `IOB.XLM` token balances.
5. **ioBanker LP Price Per Share (PPS) & Annualized Yield**:
   - Integrated live PPS and fee APY summary mini-badges directly on each deposit card.
   - Dedicated windowed and standalone app (`pps.html` / `id: 'iobpps'`) tracking **BTS / IOB.XRP** (`1.19.133`, `1.3.6032`) and **BTS / IOB.XLM** (`1.19.399`, `1.3.6445`).
   - Computes **Invariant PPS ($PPS_k = \sqrt{R_A \cdot R_B} / S$)** to measure pure accumulated 0.50% swap-fee yields without impermanent loss distortion, plus native token and BTS per-share values.
   - Compounded APY and APR calculated against static JSON baseline snapshots (`pps_snapshots.json` and zero-CORS `pps-snapshots.js`), with in-browser checkpointing and an automated updater (`update_pps_snapshots.py`).
   - USD values use the HONEST.USD median feed (`2.4.294`, `PoolMath.btsUsdFromFeed`), not an XBTSX pool.
   - A pool that was emptied and refilled carries `restarted_at`: its yield is measured only from snapshots taken since. `1.19.399` was refilled on 2026-12-18.
6. **Direct Pool Link**: Offers one-click buttons to launch `ioBanker LP PPS` (`iobpps`) and `PoolTool` (`pooltool`) to view pools or swap newly deposited assets.
7. **Standalone Fallback**: Supports manual account name or `1.2.x` ID resolution when opened outside the desktop window manager.
