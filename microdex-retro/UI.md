# microDEX Retro: Ladder controls

How the ladder's price controls behave, Edge first.

## Edge

Edge puts the ladder's price nearest the spread **one price step ahead of the best order on your own
side**, so that rung is first in line and still rests on the book.

| Ladder | Edge sets | To |
|---|---|---|
| Buy | High | one step above the best bid |
| Sell | Low | one step below the best ask |

The button names what it will do ("Edge: just above bid" / "Edge: just below ask"). While the pointer
is on it, the price box it will set wears the same four-colour frame.

### Example (Buy)

Best bid 0.0008248, best ask 0.0008347, Total 1000 BTS, Steps 5 (200 BTS a rung), quote IOB.XLM.

- High at 0.0008248 joins the queue behind everyone already bidding that price.
- Edge sets High to **0.000825**: above 0.0008248, so it is the new best bid, and below the ask, so it
  does not fill at once.

### Why one step depends on order size

An order is stored on chain as two whole amounts, and its price is one divided by the other. The quote
amount can only move in units of the quote asset's precision (0.0001 for IOB.XLM, 4 decimals), so
the prices a rung can hold are spaced **one quote unit ÷ rung size** apart:

| Rung size | Price step |
|---|---|
| 10 BTS | 0.00001 |
| 200 BTS | 0.0000005 |
| 1000 BTS | 0.0000001 |

So Edge needs Total and Steps first (rung size = Total ÷ Steps). Edge does not follow later changes to
Total or Steps: press it again after changing them.

### When Edge does nothing

- **Spread narrower than one step** for this rung size: any price past the best bid would meet the ask.
  Edge leaves the prices and says so. Larger rungs have finer steps and may fit.
- **No bids (Buy) or no asks (Sell)** in the book, or the best prices not loaded yet.

### The other price

If the other price is already past the new one (a Buy ladder's Low above the new High), Edge moves it
to the same price, so every rung sits there.

## Rungs that fill at once

A buy rung at or above the best ask, or a sell rung at or below the best bid, fills against the
resting order straight away instead of waiting on the book. The preview checks every rung against the
exact best bid and ask (`get_limit_orders`, refreshed with the book):

- such rungs show in amber with ⚠, and the ADD button turns amber: "· N FILL NOW";
- the warning's button, **Move below the ask** (Buy) / **Move above the bid** (Sell), moves the price
  to the closest one that still rests, for this rung size. This is not Edge: it stays next to the
  other side of the spread instead of stepping ahead of your own.

No dialog asks first; the preview is the warning. A dialog appears only when the best bid and ask
are not loaded, as then nothing could be checked.

## Filling prices from the book

| Ladder | Click a bid row | Click an ask row |
|---|---|---|
| Buy | Low | High |
| Sell | High | Low |

- Shift-click fills the other price.
- **Best bid** / **Best ask** fill the same way from the top of the book.
- A click fills the row's exact price, not an 8-decimal rounding.
- −/+ and ↑/↓ move a price one unit of its last decimal (0.0371 → 0.0372).

## The preview's prices

The preview lists each rung at the price its order holds on chain, after rounding to the quote asset's
precision. A `*` marks a rung whose on-chain price differs from the ladder's price; hover it for both.

## Cancel All and Clear

At the top of the order card:

- **Cancel All**: adds a cancel for every open order this account has in the active market. Cancels go
  first in the transaction, so their funds are free for orders added after them.
- **Clear**: empties the transaction being built; nothing on chain changes. On while the
  transaction holds anything.

To replace a ladder: Cancel All, add the new ladder, sign once.
