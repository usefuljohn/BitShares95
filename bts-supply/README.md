# BTS Supply

BTS max supply, circulating supply and reserve pool, the share held by exchanges, the top holders
and vote tickets, live from the BitShares chain, as a Bitshares95 desktop window. Read-only: it never
signs or sends anything. Ported from the standalone `bts-supply-web` page (2026-12-16); vote tickets
and the ranking by total were added from a later version of that page (2026-12-20).

## Figures

| Figure | Source |
|---|---|
| Max supply | `options.max_supply` of asset `1.3.0` |
| Circulating | `current_supply` of `2.3.0` |
| Reserve pool | max supply − circulating |
| Block and time | `head_block_number` and `time` of `2.1.0` |
| Holder list | `get_asset_holders("1.3.0", 0, N)` on the asset API (sorted by active balance) |
| Holder count | `get_asset_holders_count("1.3.0")` |
| Held by exchanges | exchange-tagged balances in the top 100 by active balance ÷ circulating |
| Vote tickets | `list_tickets(101, start_id)` on the database API, paged by ticket id until all are read |
| Locked / voting weight | sums of each ticket's `amount` and `value` (the chain's own weight) |
| Active balance | holder list `amount`; for ticket holders outside the list, `core_in_balance` of `2.6.N` |
| Total | active balance + BTS in tickets |

Amounts are exact integers (BigInt) until display. BTS in open orders, collateral or vesting balances
is not counted anywhere.

## Top holders by total

The table is ranked by **Total** = active (liquid) balance + BTS in vote tickets, and % of circulating
and cumulative % use Total. The node lists holders by active balance only, so `planTotalRanking`
(`supply-math.js`) also takes every ticket holder outside that list whose total could reach the
cut-off: such an account's active balance is at most the last listed one, and its real balance is read
from its statistics object `2.6.N` (`core_in_balance`). Accounts outside the list with no tickets can't
reach the cut-off, so the ranking is exact up to the node's list length (100). On 2026-12-20 this added
0 accounts to the top 25, 2 to the top 50 and 3 to the top 100, with 0, 1 and 5 batched `get_objects`
calls. If the tickets can't be read, the table falls back to active balance and hides Total and In
tickets; if the `2.6.N` lookup fails, the summary says ticket-heavy accounts may be missing.

## Vote tickets

Tiles for BTS locked in tickets (and % of circulating), total voting weight and open tickets; a table
by lock period (`current_type`); and the top ticket holders with their **main lock**, the lock period
holding most of their ticket BTS (many pair a big 720-day ticket with a token 1 BTS forever ticket).
Weights, from bitshares-core `ticket_object.hpp`: 2× for 180 days, 4× for 360 days, 8× for 720 days;
forever tickets start at 8× and fall to 0 over two years, and their BTS can never be withdrawn. A ticket's
`value` is its own weight: the chain's vote tally combines it with liquid BTS under extra rules.

## Node access

The app keeps its own WebSocket (`RpcClient` in `app.js`) instead of `B95.rpc`, because
`get_asset_holders` is on the **asset** API and the desktop bridge only passes database and history
calls. Many nodes refuse the asset API to anonymous users: **Automatic** tries the nodes in `app.js`
in order, keeps the first that allows the holder list, and otherwise falls back to the first that
answered (supply only). `?node=wss://…` and `?top=25|50|100` work in Pop-out.

## Desktop integration

- Refreshes every minute while the window can be seen (`B95.visible()`); stops while minimized.
- Marks the desktop's logged-in account if it is in the holder or ticket holder list.
- `list_tickets` and `get_objects` are database-API calls the bridge would allow, but they stay on the
  app's own socket so supply, holders and tickets come from one node.
- Has its own Content-Security-Policy (scripts, styles and fonts from this origin only; network
  limited to WebSocket), the strictest of the desktop's apps.

## Labels

`labels.js` holds the account tags: `confirmed` exact names (solid tag, each with a `source`) and
name `hints` (outlined tag ending in `?`; anyone can register such a name). Only `kind: 'exchange'`
counts towards "Held by exchanges".

## Files

- `index.html`: page and CSP. `style.css`: the desktop's dark app theme (blue = circulating, orange = reserve).
- `app.js`: node connection, queries and rendering (chain data goes in with `textContent` only).
- `supply-math.js`: formatting, percentages, labels, exchange share, ticket totals and the ranking by
  total; tested by `tests/test_bts_supply.js`.
- `labels.js`: account labels.
