# BTWTY.BTC Gateway (BTC)

The BTWTY.BTC gateway's user web app as a BitShares95 desktop window: proof of reserves,
the user's Bitcoin deposit address, and the exact transfer and memo for a withdrawal.
It is a port of the gateway project's `web/` app (`index.html`, `app.js`, `style.css`,
`qrcode.js`). Nothing is signed here.

## Tabs

1. **Reserves**: the gateway's total custodied BTC against the circulating BTWTY.BTC
   supply, with the backing ratio. The circulating supply is also read from your own
   BitShares node and compared with the gateway's figure. When the gateway does not
   answer, the window still shows the on-chain supply.
2. **Deposit BTC**: looks up the BTC deposit address for a BitShares account and shows it
   with a QR code. The account logged in on the desktop is filled in. A first lookup assigns
   that account its address, so nothing is looked up until you press the button. The app
   shows the address only if it is a valid Bitcoin address on the gateway's network and was
   issued for the account you asked about.
3. **Withdraw BTC**: checks a Bitcoin address locally (bech32/bech32m/base58 checksums,
   network, not a gateway deposit address you looked up here), shows the fee breakdown,
   and gives the transfer fields and the required `btc:<address>` memo to send from your
   wallet. With a desktop login it shows that account's BTWTY.BTC balance and a **Use max**
   button.

## Setup

The app reads the gateway's four public API routes (`/api/info`, `/api/status`,
`/api/reserves`, `/api/deposit_address`) from another site, so two settings must agree:

| Where | Setting |
|---|---|
| `btc-gateway/config.js` | `apiUrl`: the gateway's `https://` address (now the placeholder `https://YOUR_GATEWAY_DOMAIN_HERE`) |
| Gateway: `deploy/btc-gateway-web.nginx.conf` | the `$btc_gateway_cors_origin` map lists this desktop's origin (now the placeholder `https://YOUR_B95_ORIGIN_HERE`, plus `http://127.0.0.1:8096`) |

Until both are set, the window shows *Gateway not configured* and `build_public.py` warns.

`apiUrl` must be `https://`. Plain `http://` is accepted only for this machine, because
over plain HTTP anyone on the network path could swap the deposit address. A desktop opened
as a file (`file://`) can't read the API; run `server.py` or use the website.

### Local test

```bash
# In the gateway project: the gateway UI on :8080, readable by the desktop on :8096
python3 web/serve.py --cors-origin http://127.0.0.1:8096
```

Then set `apiUrl: 'http://127.0.0.1:8080'` in `config.js` and open the desktop with
`./run.sh`. Put the placeholder (or the production address) back before building the public copy.

## Desktop integration

- Fills in the desktop's logged-in account; **Log in** / **Switch account** opens the desktop login.
- Copy buttons raise desktop notifications.
- **BTC pools ↗** opens Pool Stats Lite (BTWTY.BTC pool depth and BTC Compare).
- Opened on its own (Pop-out), it connects to a BitShares node itself and shows no desktop login.
