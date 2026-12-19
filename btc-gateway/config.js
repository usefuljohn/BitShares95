// BTWTY.BTC Gateway app settings. After editing, reload the window (and rebuild the public copy).
//
// apiUrl is the gateway's web front (nginx, or web/serve.py) that answers /api/info, /api/status,
// /api/reserves and /api/deposit_address. That front must list this desktop's origin for CORS:
// the $btc_gateway_cors_origin map in deploy/btc-gateway-web.nginx.conf, or serve.py --cors-origin.
//
// Use the gateway's https:// address. A plain http:// address is accepted only for this machine
// (127.0.0.1 or localhost), for testing against web/serve.py: over plain HTTP anyone on the network
// path could swap the deposit address shown to users. For a local test, set it to
// http://127.0.0.1:8080 and start the gateway UI with
//   python3 web/serve.py --cors-origin http://127.0.0.1:8096
window.BTC_GATEWAY_CONFIG = Object.freeze({
  apiUrl: 'https://btc.bitshares95.com'
});
