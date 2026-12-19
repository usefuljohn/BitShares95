# BTS Supply

BTS max supply, circulating supply and reserve pool, the share held by exchanges, and the top
holders, live from the BitShares chain, as a Bitshares95 desktop window. Read-only: it never signs
or sends anything. Ported from the standalone `bts-supply-web` page (2026-12-16).

## Figures

| Figure | Source |
|---|---|
| Max supply | `options.max_supply` of asset `1.3.0` |
| Circulating | `current_supply` of `2.3.0` |
| Reserve pool | max supply − circulating |
| Block and time | `head_block_number` and `time` of `2.1.0` |
| Top holders | `get_asset_holders("1.3.0", 0, N)` on the asset API |
| Holder count | `get_asset_holders_count("1.3.0")` |
| Held by exchanges | exchange-tagged balances in the top 100 ÷ circulating |

Holder balances are liquid balances only: BTS in open orders, collateral or vesting balances is not
counted. Amounts are exact integers (BigInt) until display.

## Node access

The app keeps its own WebSocket (`RpcClient` in `app.js`) instead of `B95.rpc`, because
`get_asset_holders` is on the **asset** API and the desktop bridge only passes database and history
calls. Many nodes refuse the asset API to anonymous users: **Automatic** tries the nodes in `app.js`
in order, keeps the first that allows the holder list, and otherwise falls back to the first that
answered (supply only). `?node=wss://…` and `?top=25|50|100` work in Pop-out.

## Desktop integration

- Refreshes every minute while the window can be seen (`B95.visible()`); stops while minimized.
- Marks the desktop's logged-in account if it is in the list.
- Has its own Content-Security-Policy (scripts, styles and fonts from this origin only; network
  limited to WebSocket), the strictest of the desktop's apps.

## Labels

`labels.js` holds the account tags: `confirmed` exact names (solid tag, each with a `source`) and
name `hints` (outlined tag ending in `?`; anyone can register such a name). Only `kind: 'exchange'`
counts towards "Held by exchanges".

## Files

- `index.html`: page and CSP. `style.css`: the desktop's dark app theme (blue = circulating, orange = reserve).
- `app.js`: node connection, queries and rendering (chain data goes in with `textContent` only).
- `supply-math.js`: formatting, percentages, labels and exchange share; tested by `tests/test_bts_supply.js`.
- `labels.js`: account labels.
