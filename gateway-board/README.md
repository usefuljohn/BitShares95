# Gateway Board

One BitShares95 app with a tab per AMM relative-ratio price board and swap terminal,
laid out like FlashCascade. It replaces the separate XRP·USDT, XRP·BTC and BTC·XAUT Board apps
(and before them the `xrp-usdt/`, `xrp-btc/` and `btc-xaut/` folders, one design copied three times).

| Tab | Address | Route (base → quote) | Pools |
|---|---|---|---|
| XRP·BTC | `#xrp-btc` | IOB.XRP → BTS → BTWTY.BTC | 1.19.133, 1.19.539 |
| XLM·BTC | `#xlm-btc` | IOB.XLM → BTS → BTWTY.BTC | 1.19.399, 1.19.539 |
| EOS·BTC | `#eos-btc` | BTWTY.EOS → TWENTIX → BTWTY.BTC | 1.19.273, 1.19.540 |
| XLM·XRP | `#xlm-xrp` | IOB.XLM → BTS → IOB.XRP | 1.19.399, 1.19.133 |

EOS·BTC goes through TWENTIX because that EOS pool is the deeper one: on 2026-12-23 it held 2,216 EOS,
against 78 in the BTS / BTWTY.EOS pool (1.19.277).

The XRP·USDT and BTC·XAUT tabs were dropped with the XBTSX assets in December 2026. Old links to them
open the last tab used, else XRP·BTC.

The page opens on `#<board>`, else `?board=<board>` (links to the old apps), else the last tab
used in this browser, else XRP·BTC. The boards are configured in `boards.js` (the comment at its
top lists every field); to add a tab, add an entry there.

## Shared across tabs

- **Account**: one Signer field in the header. Inside the desktop it takes the logged-in account.
- **Quote unit**: one BTC ⇄ Satoshi setting for the boards quoted in BTC; the toggle shows on those tabs.
- **Chain data**: one `get_objects` read for all 5 pools and their assets, and one
  `get_account_balances` read, on load, on Refresh and when the desktop's node comes online. Only
  the visible tab is redrawn; the others redraw when shown.
- **Log**: one log under the boards, each line tagged with its board.

Each tab keeps its own mode (buy / sell), amounts, slippage, route table and transaction, so
switching tabs loses nothing.

## What a board shows

- **Composite spot price**: the quote per base, as the product of each pool's reserve ratio along
  the route. For example, for XRP·BTC:

  `(BTS / XRP) × (BTC / BTS) = BTWTY.BTC / IOB.XRP`

  With its inverse, and the effective ask, bid and spread. Those come from simulating a trade both ways
  through the pools, including pool and market fees. The trade is 1% of the thinnest pool on the route,
  and the board shows its size ("Quoted for").
- **Route**: one node per asset with your balance, and one card per pool with its fee, the rate
  each side trades at and its reserves.
- **BTC ⇄ Satoshi toggle** on boards quoted in BTC: switches every price, balance, input and chip.

## Buy and sell

- **▲ BUY** spends the quote along the route to the base.
- **▼ SELL** sells the base along the route back to the quote.

Type in either field; the other follows at spot, and the one you typed stays as typed when prices
refresh. The quick amounts under each field are sized from the live reserves: the largest is at most 5%
of the thinnest pool on the route. Each swap is one transaction of chained
`liquidity_pool_exchange` (op 63) operations, one per pool. Leg 1 sells your input; every later
leg sells only what the previous leg guarantees (`min_to_receive` at your slippage tolerance). So
the transaction can't fail partway through on slippage; it either fills all legs or none. Whatever a
leg returns above its minimum isn't sold on: it stays in your account as the asset between the pools,
and the estimate leaves it out. If a leg's minimum rounds down to 0, no request is built. The route
table shows each leg's input, expected and minimum output, fee and price impact.

Nothing is signed here. **Sign in Beet** opens the request as a deeplink (`rawbeetvault://` by
default); **Download JSON** saves it for BeetVault's Local JSON page; **Copy JSON** copies it.

## Accounts

Inside the desktop, the page takes the logged-in account. Opened on its own (Pop-out), it
remembers the last account typed in this browser (`gateway_board_account`). Until it has one, it
falls back to the keys the old apps used (`xrp_usdt_account`, `xrp_btc_account`,
`btc_xaut_account`), then `iob_account_id`.

The desktop moves windows saved under the old app ids (`xrpusdt`, `xrpbtc`, `btcxaut`) to
`gatewayboard`, keeping their position. They open on XRP·BTC.

## Files

```
gateway-board/
├── index.html   # the page: tabs, shared header, one board per tab from a template, N-pool swap engine
├── boards.js    # SWAP_ASSETS and SWAP_BOARDS
└── README.md
```

It uses `shared/b95-bridge.js`, `shared/beetvault.js` and `shared/pool-math.js`
(`calculatePoolSwap`).
