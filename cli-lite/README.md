# BTS in Sats (`cli-lite`)

The price of BTS in satoshis, read from the BTS / BTWTY.BTC liquidity pool on the BitShares DEX,
with a swap and deposit builder for the pools behind it. On the desktop it opens as
**Pool Stats Lite**.

## Running it

Part of the BitShares95 desktop: open it from the desktop icon or app menu. It reads the chain
through the desktop's node connection and fills in the logged-in account
(`../shared/b95-bridge.js`). Opened on its own (Pop-out), the bridge connects to a public node
itself.

## Where the price comes from

| Pool | Pair | Used for |
|---|---|---|
| `1.19.539` | BTS / BTWTY.BTC | The headline price: BTWTY.BTC reserve in sats / BTS reserve |
| `1.19.540` | TWENTIX / BTWTY.BTC | Second price, first leg: sats per TWENTIX |
| `1.19.0` | BTS / TWENTIX | Second price, second leg: BTS per TWENTIX |

- **Second price.** Sats per TWENTIX divided by BTS per TWENTIX gives BTS in sats again, from
  reserves the headline price doesn't touch. The app shows the gap between the two and whether it
  is wider than the three pools' fees added together. Market fees are not counted.
- **Spot prices.** Both are reserve ratios before fees and price impact. The builder quotes what a
  trade of a given size would get.
- **Sats means BTWTY.BTC.** One unit of BTWTY.BTC is counted as one sat, so the price is right only
  while BTWTY.BTC is worth a bitcoin. Both prices rest on it, so the gap between them won't show if
  it isn't.
- **No stand-ins.** If a pool is missing, empty or not the expected pair, its price is a dash. If a
  refresh fails, the last prices stay up with the time they were read.

Pool size is twice the pool's BTC side, or twice its BTS side at the headline price. An LP share is
pool size divided by share supply.

## Transactions

**Swap** (op 63, `liquidity_pool_exchange`) and **Deposit** (op 61, `liquidity_pool_deposit`) build
a BeetVault request (`../shared/beetvault.js`) to sign by deeplink, or to download or copy as JSON.
BeetVault fills in fees and the reference block.

- The amount starts at about 1% of the pool and resets whenever the asset being typed changes.
- A swap shows its price impact, and warns from 5%. Slippage tolerance covers the price moving
  before the swap lands. It does not cover the impact of the swap itself.

## Export

**Export JSON** saves the two prices and each pool's reserves, fee, size in sats and LP share value.

## License

MIT, see [LICENSE](LICENSE).
