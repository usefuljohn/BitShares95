// BTWTY.BTC Gateway for the BitShares95 desktop, ported from the gateway's own web/app.js.
// Gateway data comes from the four public API routes at config.js's apiUrl (read cross-origin, so
// the gateway's web front must allow this desktop's origin). The desktop bridge supplies the
// logged-in account, notifications and read-only node calls. Nothing is signed here.
(function () {
  'use strict';

  var BTS_NAME_RE = /^[a-z][a-z0-9.-]{0,62}$/;
  var DEFAULT_ASSET_SYMBOL = 'BTWTY.BTC';
  var CONFIG_FILE = 'btc-gateway/config.js';
  var BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  var BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  var BECH32_CONST = 1;
  var BECH32M_CONST = 0x2bc830a3;
  var BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  var DUST_LIMIT_SAT = 546;
  var MAX_BTC_SAT = 2100000000000000;

  var STORAGE_ACCOUNT_KEY = 'btwty_bts_account';
  var STORAGE_NETWORK_KEY = 'btwty_gateway_network';
  var STORAGE_KNOWN_ADDRS_KEY = 'btwty_known_deposit_addrs';
  var STATUS_POLL_MS = 30000;
  var lastStatusAt = 0;

  // Pure JS synchronous SHA-256 (works over plain HTTP LAN too, where crypto.subtle may be absent)
  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Bytes(bytes) {
    var msgLen = bytes.length;
    var bitLenHi = Math.floor((msgLen * 8) / 0x100000000);
    var bitLenLo = (msgLen * 8) >>> 0;
    var totalLen = Math.ceil((msgLen + 9) / 64) * 64;
    var buf = new Uint8Array(totalLen);
    buf.set(bytes, 0);
    buf[msgLen] = 0x80;
    var view = new DataView(buf.buffer);
    view.setUint32(totalLen - 8, bitLenHi, false);
    view.setUint32(totalLen - 4, bitLenLo, false);

    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Uint32Array(64);

    for (var offset = 0; offset < totalLen; offset += 64) {
      for (var i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (var j = 16; j < 64; j++) {
        var s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        var s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }

      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var k = 0; k < 64; k++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ ((~e) & g);
        var temp1 = (h + S1 + ch + SHA256_K[k] + w[k]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;

        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    var out = new Uint8Array(32);
    var outView = new DataView(out.buffer);
    outView.setUint32(0, h0, false); outView.setUint32(4, h1, false);
    outView.setUint32(8, h2, false); outView.setUint32(12, h3, false);
    outView.setUint32(16, h4, false); outView.setUint32(20, h5, false);
    outView.setUint32(24, h6, false); outView.setUint32(28, h7, false);
    return out;
  }

  function bech32Polymod(values) {
    var chk = 1;
    for (var p = 0; p < values.length; p++) {
      var top = chk >>> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ values[p];
      for (var i = 0; i < 5; i++) {
        if ((top >>> i) & 1) {
          chk ^= BECH32_GEN[i];
        }
      }
    }
    return chk >>> 0;
  }

  function bech32HrpExpand(hrp) {
    var ret = [];
    for (var i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >>> 5);
    ret.push(0);
    for (var j = 0; j < hrp.length; j++) ret.push(hrp.charCodeAt(j) & 31);
    return ret;
  }

  function convertBits(data, fromBits, toBits, pad) {
    var acc = 0;
    var bits = 0;
    var ret = [];
    var maxv = (1 << toBits) - 1;
    for (var p = 0; p < data.length; p++) {
      var value = data[p];
      if (value < 0 || (value >>> fromBits) !== 0) return null;
      acc = (acc << fromBits) | value;
      bits += fromBits;
      while (bits >= toBits) {
        bits -= toBits;
        ret.push((acc >>> bits) & maxv);
      }
    }
    if (pad) {
      if (bits > 0) ret.push((acc << (toBits - bits)) & maxv);
    } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
      return null;
    }
    return ret;
  }

  function decodeSegwitAddress(addr) {
    if (!addr || addr.length < 8 || addr.length > 90) return null;
    var hasLower = /[a-z]/.test(addr);
    var hasUpper = /[A-Z]/.test(addr);
    if (hasLower && hasUpper) return { error: 'Mixed-case bech32 addresses are invalid' };

    var lower = addr.toLowerCase();
    var pos = lower.lastIndexOf('1');
    if (pos < 1 || pos + 7 > lower.length) return null;

    var hrp = lower.slice(0, pos);
    if (hrp !== 'bc' && hrp !== 'tb') return null;

    var data = [];
    for (var i = pos + 1; i < lower.length; i++) {
      var d = BECH32_CHARSET.indexOf(lower.charAt(i));
      if (d === -1) return { error: 'Invalid character in bech32 address' };
      data.push(d);
    }

    var polymod = bech32Polymod(bech32HrpExpand(hrp).concat(data));
    var encoding = null;
    if (polymod === BECH32_CONST) encoding = 'bech32';
    else if (polymod === BECH32M_CONST) encoding = 'bech32m';
    else return { error: 'Invalid Bitcoin address checksum (check for typos)' };

    var witver = data[0];
    var program = convertBits(data.slice(1, data.length - 6), 5, 8, false);
    if (!program) return { error: 'Invalid SegWit witness program encoding' };

    if (witver === 0 && encoding !== 'bech32') {
      return { error: 'SegWit v0 addresses must use Bech32 encoding' };
    }
    if (witver >= 1 && encoding !== 'bech32m') {
      return { error: 'Taproot (v1) addresses must use Bech32m encoding' };
    }

    var addressType = null;
    if (witver === 0 && program.length === 20) addressType = 'P2WPKH (Native SegWit)';
    else if (witver === 0 && program.length === 32) addressType = 'P2WSH (SegWit Script)';
    else if (witver === 1 && program.length === 32) addressType = 'P2TR (Taproot)';
    else return { error: 'Unsupported SegWit witness version or program length' };

    return {
      network: hrp === 'bc' ? 'mainnet' : 'testnet',
      type: addressType,
      normalized: lower
    };
  }

  function decodeBase58Exact(addr) {
    if (!addr || addr.length < 25 || addr.length > 35) return null;
    var bytes = [];
    for (var i = 0; i < addr.length; i++) {
      var carry = BASE58_ALPHABET.indexOf(addr.charAt(i));
      if (carry === -1) return null;
      for (var j = 0; j < bytes.length; j++) {
        carry += bytes[j] * 58;
        bytes[j] = carry & 0xff;
        carry >>>= 8;
      }
      while (carry > 0) {
        bytes.push(carry & 0xff);
        carry >>>= 8;
      }
    }
    for (var z = 0; z < addr.length && addr.charAt(z) === '1'; z++) {
      bytes.push(0);
    }
    bytes.reverse();
    if (bytes.length !== 25) {
      return { error: 'Invalid Legacy/P2SH address length' };
    }

    var payload = new Uint8Array(bytes.slice(0, 21));
    var checksum = sha256Bytes(sha256Bytes(payload));
    for (var c = 0; c < 4; c++) {
      if (checksum[c] !== bytes[21 + c]) {
        return { error: 'Invalid Bitcoin address checksum (check for typos)' };
      }
    }

    var ver = bytes[0];
    if (ver === 0x00) return { network: 'mainnet', type: 'P2PKH (Legacy)', normalized: addr };
    if (ver === 0x05) return { network: 'mainnet', type: 'P2SH', normalized: addr };
    if (ver === 0x6f) return { network: 'testnet', type: 'P2PKH (Legacy)', normalized: addr };
    if (ver === 0xc4) return { network: 'testnet', type: 'P2SH', normalized: addr };
    return { error: 'Unsupported Bitcoin address version byte' };
  }

  function normalizeBtcAddress(address) {
    var trimmed = (address || '').trim();
    var lower = trimmed.toLowerCase();
    if (lower.startsWith('bc1') || lower.startsWith('tb1')) {
      return lower;
    }
    return trimmed;
  }

  function validateBtcAddress(address, expectedNetwork) {
    var trimmed = (address || '').trim();
    if (!trimmed) {
      return { valid: false, error: 'Please enter a Bitcoin address.' };
    }
    if (/\s/.test(trimmed)) {
      return { valid: false, error: 'Bitcoin address cannot contain spaces.' };
    }

    var lower = trimmed.toLowerCase();
    var decoded = null;
    if (lower.startsWith('bc1') || lower.startsWith('tb1')) {
      decoded = decodeSegwitAddress(trimmed);
    } else if (/^[123mn]/.test(trimmed)) {
      decoded = decodeBase58Exact(trimmed);
    } else {
      return {
        valid: false,
        error:
          expectedNetwork === 'testnet'
            ? 'Unrecognized Bitcoin testnet address (expected tb1..., m..., n..., or 2...).'
            : 'Unrecognized Bitcoin address (expected bc1..., 1..., or 3...).'
      };
    }

    if (!decoded) {
      return { valid: false, error: 'Invalid Bitcoin address format.' };
    }
    if (decoded.error) {
      return { valid: false, error: decoded.error };
    }
    if (expectedNetwork && decoded.network !== expectedNetwork) {
      return {
        valid: false,
        error:
          decoded.network.charAt(0).toUpperCase() +
          decoded.network.slice(1) +
          ' address cannot be used on the ' +
          expectedNetwork +
          ' gateway.'
      };
    }

    return {
      valid: true,
      network: decoded.network,
      type: decoded.type,
      normalized: decoded.normalized
    };
  }

  function validateBtsAccountName(raw) {
    var clean = (raw || '').trim().toLowerCase();
    if (!clean) {
      return { valid: false, value: '', error: 'Please enter your BitShares account name.' };
    }
    if (!BTS_NAME_RE.test(clean)) {
      return {
        valid: false,
        value: clean,
        error: 'Account name must start with a letter and use only lowercase letters, numbers, "." or "-" (max 63 chars).'
      };
    }
    return { valid: true, value: clean, error: null };
  }

  function parseBtcToSat(raw) {
    var str = (raw || '').trim();
    if (!str) return { valid: false, error: null, sat: null };
    // Many locales (and their mobile decimal keypads) use a comma as the decimal separator
    if (str.indexOf('.') === -1 && str.indexOf(',') === str.lastIndexOf(',')) {
      str = str.replace(',', '.');
    }
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(str)) {
      return { valid: false, error: 'Enter a valid numeric amount (up to 8 decimal places).', sat: null };
    }
    var parts = str.split('.');
    var wholeStr = parts[0] || '0';
    var fracStr = parts[1] || '';
    if (fracStr.length > 8) {
      return { valid: false, error: 'Bitcoin supports at most 8 decimal places.', sat: null };
    }
    var whole = parseInt(wholeStr, 10);
    var frac = parseInt((fracStr + '00000000').slice(0, 8), 10);
    var sat = whole * 100000000 + frac;
    if (!Number.isSafeInteger(sat) || sat > MAX_BTC_SAT) {
      return { valid: false, error: 'Amount exceeds maximum Bitcoin supply.', sat: null };
    }
    return { valid: true, error: null, sat: sat };
  }

  function formatSatToBtc(sat) {
    if (typeof sat !== 'number' || !Number.isFinite(sat)) return '—';
    var sign = sat < 0 ? '-' : '';
    var abs = Math.round(Math.abs(sat));
    var whole = Math.floor(abs / 100000000);
    var frac = String(abs % 100000000).padStart(8, '0');
    return sign + whole + '.' + frac;
  }

  function formatSatBoth(sat) {
    if (typeof sat !== 'number' || !Number.isFinite(sat)) return '—';
    return formatSatToBtc(sat) + ' BTC (' + sat.toLocaleString('en-US') + ' sat)';
  }

  /*
   * The gateway API base from config.js's apiUrl, as { base, host, error }. Only https:// is
   * accepted, except plain http:// to this machine for testing against web/serve.py: over plain
   * HTTP anyone on the network path could swap the deposit address shown to users.
   */
  function resolveApiBase(raw, pageProtocol) {
    var value = typeof raw === 'string' ? raw.trim() : '';
    if (!value || value.indexOf('YOUR_') !== -1) {
      return { base: null, host: null, error: 'Gateway not configured yet: set apiUrl in ' + CONFIG_FILE + '.' };
    }
    var url;
    try {
      url = new URL(value);
    } catch (_) {
      return { base: null, host: null, error: 'apiUrl in ' + CONFIG_FILE + ' is not a valid address.' };
    }
    var loopback = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      return {
        base: null, host: null,
        error: 'apiUrl in ' + CONFIG_FILE + ' must start with https:// (plain http:// only for 127.0.0.1).'
      };
    }
    if (url.username || url.password || url.search || url.hash) {
      return { base: null, host: null, error: 'apiUrl in ' + CONFIG_FILE + ' must be a plain address, without a query.' };
    }
    if (pageProtocol === 'file:') {
      return {
        base: null, host: url.host,
        error: 'A desktop opened as a file cannot read the gateway API: run server.py (./run.sh) or use the website.'
      };
    }
    return { base: url.origin + url.pathname.replace(/\/+$/, ''), host: url.host, error: null };
  }

  // A BitShares amount (integer units at the asset's precision) as satoshi-equivalent, or null
  function chainToSat(raw, precision) {
    var units = Number(raw);
    var p = Number(precision);
    if (!Number.isSafeInteger(units) || !Number.isInteger(p) || p < 0 || p > 8) return null;
    var sat = units * Math.pow(10, 8 - p);
    return Number.isSafeInteger(sat) ? sat : null;
  }

  // Expose pure helpers for testing
  window.GatewayHelpers = {
    sha256Bytes: sha256Bytes,
    validateBtcAddress: validateBtcAddress,
    normalizeBtcAddress: normalizeBtcAddress,
    validateBtsAccountName: validateBtsAccountName,
    parseBtcToSat: parseBtcToSat,
    formatSatToBtc: formatSatToBtc,
    resolveApiBase: resolveApiBase,
    chainToSat: chainToSat
  };

  // --- UI Controller ---
  if (typeof document === 'undefined' || !document.getElementById('deposit-form')) {
    return;
  }

  // localStorage access itself can throw (storage blocked, some private modes)
  function storageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (_) {
      // Storage blocked or full: the page works without it
    }
  }

  // The desktop bridge (absent only if ../shared/b95-bridge.js failed to load)
  var bridge = window.B95 || null;
  var API = resolveApiBase((window.BTC_GATEWAY_CONFIG || {}).apiUrl, location.protocol);

  // No cookies or referrer go to the gateway; its answers are public
  function apiFetch(path) {
    return fetch(API.base + path, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  }

  var state = {
    network: storageGet(STORAGE_NETWORK_KEY) || 'mainnet',
    info: null,
    knownDepositAddresses: loadKnownAddresses(),
    depositAddress: null,
    depositAccount: null,
    desktopAccount: null,   // { name, id } logged in on the desktop
    balanceSat: null,       // desktopAccount's asset balance, satoshi-equivalent
    balanceAccount: null
  };

  function assetSymbol() {
    return (state.info && state.info.asset_symbol) || DEFAULT_ASSET_SYMBOL;
  }

  // The gateway asset's chain object, looked up once through the desktop's node
  var assetLookup = null;
  var assetLookupSymbol = null;
  function lookupAsset() {
    var symbol = assetSymbol();
    if (!bridge) return Promise.reject(new Error('Desktop bridge unavailable'));
    if (!assetLookup || assetLookupSymbol !== symbol) {
      assetLookupSymbol = symbol;
      assetLookup = bridge.rpc('lookup_asset_symbols', [[symbol]]).then(function (res) {
        var asset = res && res[0];
        if (!asset || !asset.id) throw new Error('Asset ' + symbol + ' not found on BitShares');
        return asset;
      });
      assetLookup.catch(function () { assetLookup = null; });
    }
    return assetLookup;
  }

  function loadKnownAddresses() {
    try {
      var raw = storageGet(STORAGE_KNOWN_ADDRS_KEY);
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr);
      }
    } catch (_) {
      // Ignore corrupt storage
    }
    return new Set();
  }

  function rememberDepositAddress(addr) {
    var norm = normalizeBtcAddress(addr);
    if (!norm) return;
    state.knownDepositAddresses.add(norm);
    storageSet(
      STORAGE_KNOWN_ADDRS_KEY,
      JSON.stringify(Array.from(state.knownDepositAddresses).slice(-20))
    );
  }

  function detectNetworkFromAddress(addr) {
    var lower = (addr || '').trim().toLowerCase();
    if (lower.startsWith('bc1')) return 'mainnet';
    if (lower.startsWith('tb1')) return 'testnet';
    return null;
  }

  function setNetwork(net) {
    if (net !== 'mainnet' && net !== 'testnet') return;
    state.network = net;
    storageSet(STORAGE_NETWORK_KEY, net);

    var pill = document.getElementById('network-pill');
    pill.textContent = net;
    pill.className = 'net-pill ' + net;

    var netLabel = document.getElementById('deposit-network-name');
    netLabel.textContent = 'Bitcoin ' + net;

    var withdrawInput = document.getElementById('withdraw-btc-input');
    withdrawInput.placeholder =
      net === 'testnet'
        ? 'tb1q... (SegWit), tb1p... (Taproot), m.../n..., or 2...'
        : 'bc1q... (SegWit), bc1p... (Taproot), 1..., or 3...';

    updateWithdrawWizard();
  }

  function copyText(text, btn, label) {
    function markCopied() {
      if (bridge) bridge.notify('Copied to Clipboard', (label || 'Value') + ': ' + text);
      if (!btn) return;
      if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
      btn.textContent = 'Copied \u2713';
      btn.classList.add('btn-copied');
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(function () {
        btn.textContent = btn.dataset.origLabel;
        btn.classList.remove('btn-copied');
      }, 1800);
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(markCopied).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }

    function fallbackCopy() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'sr-only-copy';
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand('copy')) markCopied();
      } finally {
        document.body.removeChild(ta);
      }
    }
  }

  function renderChunkedAddress(container, address) {
    container.textContent = '';
    for (var i = 0; i < address.length; i += 4) {
      var span = document.createElement('span');
      span.className = 'addr-chunk';
      span.textContent = address.slice(i, i + 4);
      container.appendChild(span);
    }
  }

  function renderQr(container, text) {
    container.textContent = '';
    if (window.GatewayQR && typeof window.GatewayQR.renderSvgElement === 'function') {
      try {
        container.appendChild(window.GatewayQR.renderSvgElement(document, text, 4));
      } catch (_) {
        container.textContent = 'QR unavailable';
      }
    }
  }

  async function loadInfo() {
    var banner = document.getElementById('api-error-banner');
    var bannerText = document.getElementById('api-error-text');
    if (!API.base) {
      bannerText.textContent = API.error;
      document.getElementById('retry-info-btn').hidden = true;
      banner.hidden = false;
      return;
    }
    try {
      var res = await apiFetch('/api/info');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      var prevSymbol = assetSymbol();
      state.info = data;
      banner.hidden = true;
      if (assetSymbol() !== prevSymbol) loadBalance();

      // The gateway's own setting wins over the stored value
      if ((data.network === 'mainnet' || data.network === 'testnet') && data.network !== state.network) {
        setNetwork(data.network);
      }

      var symbol = assetSymbol();
      var symNodes = document.querySelectorAll('.asset-symbol');
      for (var i = 0; i < symNodes.length; i++) {
        symNodes[i].textContent = symbol;
      }

      document.getElementById('gateway-title').textContent = symbol + ' Gateway';
      document.title = symbol + ' Gateway';

      var limits = data.limits || {};
      var fees = data.fees || {};
      var confs = data.confirmations || {};

      document.getElementById('chip-min-deposit').textContent = formatSatBoth(limits.minimum_deposit_sat);
      document.getElementById('chip-deposit-fee').textContent = formatSatBoth(fees.deposit_fee_sat);

      var small = confs.small_lt_01btc != null ? confs.small_lt_01btc : 3;
      var std = confs.standard_01_10btc != null ? confs.standard_01_10btc : 6;
      var large = confs.large_gt_10btc != null ? confs.large_gt_10btc : 12;
      document.getElementById('chip-confirmations').textContent =
        small + ' / ' + std + ' / ' + large + ' blocks';

      document.getElementById('min-withdraw-text').textContent =
        formatSatToBtc(limits.minimum_withdraw_sat) + ' ' + symbol +
        ' (' + (limits.minimum_withdraw_sat || 0).toLocaleString('en-US') + ' sat)';

      updateWithdrawWizard();
    } catch (_) {
      bannerText.textContent = 'Unable to reach the gateway API at ' + API.host +
        '. The gateway may be offline, or it does not allow this desktop (' + location.origin + ') yet.';
      banner.hidden = false;
    }
  }

  async function loadStatus() {
    var pill = document.getElementById('status-pill');
    var text = document.getElementById('status-text');
    lastStatusAt = Date.now();
    if (!API.base) {
      pill.className = 'status-pill down';
      text.textContent = 'Not Configured';
      pill.title = API.error;
      return;
    }
    try {
      var res = await apiFetch('/api/status');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      var btcOk = !!(data.bitcoin && data.bitcoin.connected);
      var btsOk = !!(data.bitshares && data.bitshares.connected);

      if (btcOk && btsOk) {
        pill.className = 'status-pill ok';
        text.textContent = 'Gateway Online';
        pill.title =
          'Bitcoin block ' + data.bitcoin.blocks + ' · BitShares block ' + data.bitshares.head_block;
      } else if (btcOk || btsOk) {
        pill.className = 'status-pill warn';
        text.textContent = 'Partial Connection';
        pill.title = 'Bitcoin: ' + (btcOk ? 'OK' : 'offline') + ' · BitShares: ' + (btsOk ? 'OK' : 'offline');
      } else {
        pill.className = 'status-pill down';
        text.textContent = 'Nodes Offline';
        pill.title = 'Neither Bitcoin nor BitShares node is reachable right now';
      }
    } catch (_) {
      pill.className = 'status-pill down';
      text.textContent = 'Offline';
      pill.title = 'Gateway API did not respond';
    }
  }

  function renderReserveMeter(ratioPct, kind) {
    var meter = document.getElementById('reserve-meter');
    if (!meter) return;

    var totalSegs = 20;
    while (meter.children.length < totalSegs) {
      var seg = document.createElement('span');
      seg.className = 'meter-seg';
      seg.setAttribute('aria-hidden', 'true');
      meter.appendChild(seg);
    }

    var hasRatio = typeof ratioPct === 'number' && Number.isFinite(ratioPct);
    var clamped = hasRatio ? Math.max(0, Math.min(100, ratioPct)) : 0;
    var filled = hasRatio ? Math.max(0, Math.min(totalSegs, Math.round((clamped / 100) * totalSegs))) : 0;
    meter.setAttribute('aria-valuenow', String(Math.round(clamped)));

    for (var i = 0; i < meter.children.length; i++) {
      var child = meter.children[i];
      if (i < filled) {
        child.className =
          'meter-seg is-filled' +
          (kind === 'warn' ? ' is-warn' : kind === 'down' ? ' is-down' : '');
      } else {
        child.className = 'meter-seg';
      }
    }
  }

  // The asset's circulating supply read from the desktop's own node (satoshi-equivalent), or null
  function loadChainSupply() {
    return lookupAsset().then(function (asset) {
      return bridge.rpc('get_objects', [[asset.dynamic_asset_data_id]]).then(function (objs) {
        var dyn = objs && objs[0];
        return dyn ? chainToSat(dyn.current_supply, asset.precision) : null;
      });
    }).catch(function () { return null; });
  }

  // Compares the gateway's circulating figure with the chain's, or stands in for it when missing
  function renderChainCheck(gatewaySat, chainSat) {
    var el = document.getElementById('reserve-chain-check');
    if (chainSat === null) {
      el.hidden = true;
      return;
    }
    var symbol = assetSymbol();
    if (gatewaySat === null) {
      var circBtsEl = document.getElementById('reserve-circulating-bts');
      circBtsEl.textContent = formatSatToBtc(chainSat) + ' ' + symbol;
      circBtsEl.className = 'reserve-value';
      document.getElementById('reserve-circulating-sat').textContent =
        chainSat.toLocaleString('en-US') + ' sat · from your BitShares node';
      el.hidden = true;
      return;
    }
    if (chainSat === gatewaySat) {
      el.className = 'reserve-sub chain-check ok';
      el.textContent = '✓ Matches your BitShares node';
    } else {
      el.className = 'reserve-sub chain-check warn';
      el.textContent = 'Your BitShares node reports ' + formatSatToBtc(chainSat) + ' ' + symbol +
        ' (the supply may have just changed: refresh)';
    }
    el.hidden = false;
  }

  async function loadReserves() {
    var totalBtcEl = document.getElementById('reserve-total-btc');
    var totalSatEl = document.getElementById('reserve-total-sat');
    var circBtsEl = document.getElementById('reserve-circulating-bts');
    var circSatEl = document.getElementById('reserve-circulating-sat');
    var ratioEl = document.getElementById('reserve-backing-ratio');
    var badgeEl = document.getElementById('reserve-status-badge');
    var errEl = document.getElementById('reserve-error');
    var updatedEl = document.getElementById('reserve-updated-at');
    var refreshBtn = document.getElementById('refresh-reserves-btn');

    if (refreshBtn) refreshBtn.disabled = true;
    var chainSupply = loadChainSupply();
    var gatewayCircSat = null;

    try {
      if (!API.base) throw new Error(API.error);
      var res = await apiFetch('/api/reserves');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      var symbol = data.asset_symbol || assetSymbol();

      if (typeof data.total_reserves_sat === 'number' && Number.isFinite(data.total_reserves_sat)) {
        totalBtcEl.textContent = formatSatToBtc(data.total_reserves_sat) + ' BTC';
        totalBtcEl.className = 'reserve-value';
        totalSatEl.textContent = data.total_reserves_sat.toLocaleString('en-US') + ' sat';
      } else {
        totalBtcEl.textContent = 'UNAVAILABLE';
        totalBtcEl.className = 'reserve-value down';
        totalSatEl.textContent = 'Electrum telemetry offline';
      }

      if (typeof data.circulating_supply_sat === 'number' && Number.isFinite(data.circulating_supply_sat)) {
        gatewayCircSat = data.circulating_supply_sat;
        circBtsEl.textContent = formatSatToBtc(data.circulating_supply_sat) + ' ' + symbol;
        circBtsEl.className = 'reserve-value';
        circSatEl.textContent = data.circulating_supply_sat.toLocaleString('en-US') + ' sat';
      } else {
        circBtsEl.textContent = 'UNAVAILABLE';
        circBtsEl.className = 'reserve-value down';
        circSatEl.textContent = 'BitShares telemetry offline';
      }

      if (typeof data.backing_ratio_pct === 'number' && Number.isFinite(data.backing_ratio_pct)) {
        ratioEl.textContent = data.backing_ratio_pct.toFixed(2) + '%';
        if (data.backing_ratio_pct >= 100) {
          ratioEl.className = 'reserve-value';
          badgeEl.textContent = 'BACKED >= 100%';
          badgeEl.className = 'reserve-badge ok';
          renderReserveMeter(data.backing_ratio_pct, 'ok');
        } else {
          ratioEl.className = 'reserve-value warn';
          badgeEl.textContent = 'PARTIAL RESERVE';
          badgeEl.className = 'reserve-badge warn';
          renderReserveMeter(data.backing_ratio_pct, 'warn');
        }
        errEl.hidden = true;
        errEl.textContent = '';
      } else {
        ratioEl.textContent = 'UNAVAILABLE';
        ratioEl.className = 'reserve-value down';
        badgeEl.textContent = 'TELEMETRY UNKNOWN';
        badgeEl.className = 'reserve-badge down';
        renderReserveMeter(null, 'down');
        errEl.textContent =
          'Reserve ratio cannot be verified right now because one or more chain data sources did not respond.';
        errEl.hidden = false;
      }

      if (updatedEl) {
        updatedEl.textContent = 'Last sync: ' + new Date().toLocaleTimeString([], { hour12: false });
      }
    } catch (_) {
      var why = API.base ? 'Gateway API unreachable' : 'Gateway not configured';
      totalBtcEl.textContent = 'UNAVAILABLE';
      totalBtcEl.className = 'reserve-value down';
      totalSatEl.textContent = why;

      circBtsEl.textContent = 'UNAVAILABLE';
      circBtsEl.className = 'reserve-value down';
      circSatEl.textContent = why;

      ratioEl.textContent = 'UNAVAILABLE';
      ratioEl.className = 'reserve-value down';
      badgeEl.textContent = 'TELEMETRY UNKNOWN';
      badgeEl.className = 'reserve-badge down';
      renderReserveMeter(null, 'down');

      errEl.textContent = API.base ? 'Unable to fetch reserve telemetry from the gateway API.' : API.error;
      errEl.hidden = false;
      if (updatedEl) updatedEl.textContent = 'Last sync: failed';
    } finally {
      renderChainCheck(gatewayCircSat, await chainSupply);
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  // --- Tabs ---
  function switchTab(target) {
    var tabs = ['reserves', 'deposit', 'withdraw'];
    for (var i = 0; i < tabs.length; i++) {
      var name = tabs[i];
      var active = name === target;
      var tabEl = document.getElementById('tab-' + name);
      var panelEl = document.getElementById('panel-' + name);
      if (tabEl) tabEl.setAttribute('aria-selected', String(active));
      if (panelEl) panelEl.hidden = !active;
    }
  }

  document.getElementById('tab-reserves').addEventListener('click', function () {
    switchTab('reserves');
  });
  document.getElementById('tab-deposit').addEventListener('click', function () {
    switchTab('deposit');
  });
  document.getElementById('tab-withdraw').addEventListener('click', function () {
    switchTab('withdraw');
  });

  // --- Deposit flow ---
  var btsAccountInput = document.getElementById('bts-account-input');
  var depositForm = document.getElementById('deposit-form');
  var depositSubmitBtn = document.getElementById('deposit-submit-btn');
  var depositError = document.getElementById('deposit-error');
  var depositResult = document.getElementById('deposit-result');

  var savedAccount = storageGet(STORAGE_ACCOUNT_KEY);
  if (savedAccount) {
    btsAccountInput.value = savedAccount;
  }

  function showDepositError(msg) {
    depositError.textContent = msg;
    depositError.hidden = false;
    btsAccountInput.classList.add('is-invalid');
  }

  function clearDepositError() {
    depositError.hidden = true;
    depositError.textContent = '';
    btsAccountInput.classList.remove('is-invalid');
  }

  // Never leave one account's address on screen next to another account's name or an error
  function hideDepositResult() {
    depositResult.hidden = true;
    state.depositAddress = null;
    state.depositAccount = null;
  }

  btsAccountInput.addEventListener('input', function () {
    clearDepositError();
    if (state.depositAccount && btsAccountInput.value.trim().toLowerCase() !== state.depositAccount) {
      hideDepositResult();
    }
  });

  var depositSeq = 0;

  async function fetchDepositAddress(account) {
    clearDepositError();
    hideDepositResult();
    var check = validateBtsAccountName(account);
    if (!check.valid) {
      showDepositError(check.error);
      return;
    }
    if (!API.base) {
      showDepositError(API.error);
      return;
    }

    btsAccountInput.value = check.value;
    storageSet(STORAGE_ACCOUNT_KEY, check.value);

    var seq = ++depositSeq;
    depositSubmitBtn.disabled = true;
    depositSubmitBtn.textContent = 'Looking up…';

    try {
      var res = await apiFetch('/api/deposit_address?bts_account=' + encodeURIComponent(check.value));
      var body = null;
      try {
        body = await res.json();
      } catch (_) {}

      // The account changed (typed, or switched on the desktop) while this lookup ran
      if (seq !== depositSeq || btsAccountInput.value.trim().toLowerCase() !== check.value) {
        return;
      }

      if (res.status === 400) {
        showDepositError((body && body.error) || 'Invalid BitShares account name.');
        return;
      }
      if (res.status === 404) {
        showDepositError(
          'BitShares account "' + check.value + '" was not found. Double-check the spelling.'
        );
        return;
      }
      if (res.status === 429) {
        showDepositError(
          body && body.code === 'new_address_limit'
            ? 'The gateway is handing out new deposit addresses slowly right now. Please try again within the hour.'
            : 'Too many requests. Please wait a few seconds and try again.'
        );
        return;
      }
      if (!res.ok || !body || !body.btc_address) {
        showDepositError('Gateway temporarily unavailable. Please try again in a moment.');
        return;
      }

      // Show only a well-formed address on the gateway's network, for the account asked about
      var btcAddr = typeof body.btc_address === 'string' ? body.btc_address.trim() : '';
      var addrCheck = validateBtcAddress(btcAddr, state.info ? state.info.network : null);
      if (!addrCheck.valid || (body.bts_account && body.bts_account !== check.value)) {
        showDepositError('The gateway answered with an address that does not check out, so none is shown. Please try again later.');
        return;
      }

      state.depositAddress = btcAddr;
      state.depositAccount = check.value;
      rememberDepositAddress(btcAddr);

      var detected = detectNetworkFromAddress(btcAddr);
      if (detected) setNetwork(detected);

      document.getElementById('result-bts-account').textContent = state.depositAccount;
      document.getElementById('warning-bts-account').textContent = state.depositAccount;
      renderChunkedAddress(document.getElementById('result-btc-address'), btcAddr);
      document.getElementById('wallet-uri-link').href = 'bitcoin:' + btcAddr;
      renderQr(document.getElementById('deposit-qr'), 'bitcoin:' + btcAddr);

      depositResult.hidden = false;
    } catch (_) {
      if (seq === depositSeq) {
        showDepositError('Could not reach the gateway API. Please check your connection and try again.');
      }
    } finally {
      if (seq === depositSeq) {
        depositSubmitBtn.disabled = false;
        depositSubmitBtn.textContent = 'Show deposit address';
      }
    }
  }

  depositForm.addEventListener('submit', function (evt) {
    evt.preventDefault();
    fetchDepositAddress(btsAccountInput.value);
  });

  document.getElementById('copy-deposit-btn').addEventListener('click', function () {
    if (state.depositAddress) {
      copyText(state.depositAddress, this, 'BTC deposit address for ' + state.depositAccount);
    }
  });

  // --- Desktop account (shared by every app on the desktop) ---
  var desktopAccountRow = document.getElementById('desktop-account');
  var desktopAccountText = document.getElementById('desktop-account-text');
  var desktopLoginBtn = document.getElementById('desktop-login-btn');

  function renderDesktopAccount() {
    // Opened on its own (Pop-out) there is no desktop login to offer
    desktopAccountRow.hidden = !(bridge && bridge.embedded);
    var acct = state.desktopAccount;
    desktopAccountText.textContent = acct
      ? 'Desktop account: ' + acct.name + (acct.id ? ' (' + acct.id + ')' : '')
      : 'Not logged in on the desktop.';
    desktopLoginBtn.textContent = acct ? 'Switch account' : 'Log in';
  }

  desktopLoginBtn.addEventListener('click', function () {
    if (bridge) bridge.login();
  });

  // Logging in (or switching) on the desktop selects that account here; logging out keeps what is typed
  function onDesktopContext(ctx) {
    var acct = ctx && ctx.account && ctx.account.name
      ? { name: String(ctx.account.name).toLowerCase(), id: ctx.account.id || null }
      : null;
    var prevName = state.desktopAccount ? state.desktopAccount.name : null;
    state.desktopAccount = acct;
    renderDesktopAccount();
    if ((acct ? acct.name : null) === prevName) return;

    if (acct && btsAccountInput.value.trim().toLowerCase() !== acct.name) {
      btsAccountInput.value = acct.name;
      clearDepositError();
      if (state.depositAccount && state.depositAccount !== acct.name) hideDepositResult();
    }
    loadBalance();
  }

  // --- Withdraw wizard ---
  var withdrawAddrInput = document.getElementById('withdraw-btc-input');
  var withdrawAddrFeedback = document.getElementById('withdraw-addr-feedback');
  var withdrawAmountInput = document.getElementById('withdraw-amount-input');
  var withdrawAmountFeedback = document.getElementById('withdraw-amount-feedback');

  function updateWithdrawWizard() {
    var rawAddr = withdrawAddrInput.value.trim();
    var addrValid = false;
    var normalizedAddr = '';

    if (!rawAddr) {
      withdrawAddrInput.classList.remove('is-valid', 'is-invalid');
      withdrawAddrFeedback.hidden = true;
    } else {
      var addrCheck = validateBtcAddress(rawAddr, state.network);
      if (!addrCheck.valid) {
        withdrawAddrInput.classList.remove('is-valid');
        withdrawAddrInput.classList.add('is-invalid');
        withdrawAddrFeedback.className = 'feedback error';
        withdrawAddrFeedback.textContent = addrCheck.error;
        withdrawAddrFeedback.hidden = false;
      } else if (state.knownDepositAddresses.has(addrCheck.normalized)) {
        withdrawAddrInput.classList.remove('is-valid');
        withdrawAddrInput.classList.add('is-invalid');
        withdrawAddrFeedback.className = 'feedback error';
        withdrawAddrFeedback.textContent =
          'This is a gateway deposit address, not your personal wallet. Withdrawals to gateway addresses are rejected.';
        withdrawAddrFeedback.hidden = false;
      } else {
        addrValid = true;
        normalizedAddr = addrCheck.normalized;
        withdrawAddrInput.classList.remove('is-invalid');
        withdrawAddrInput.classList.add('is-valid');
        withdrawAddrFeedback.className = 'feedback ok';
        withdrawAddrFeedback.textContent =
          '\u2713 Valid ' + addrCheck.network + ' ' + addrCheck.type + ' address';
        withdrawAddrFeedback.hidden = false;
      }
    }

    var info = state.info;
    var fees = (info && info.fees) || {};
    var limits = (info && info.limits) || {};
    var gwFeeSat = typeof fees.withdrawal_fee_sat === 'number' ? fees.withdrawal_fee_sat : null;
    var estNetFeeSat = typeof fees.estimated_network_fee_sat === 'number' ? fees.estimated_network_fee_sat : null;
    var feeRate = typeof fees.network_fee_rate_sat_per_vbyte === 'number' ? fees.network_fee_rate_sat_per_vbyte : null;
    var minWithdrawSat = typeof limits.minimum_withdraw_sat === 'number' ? limits.minimum_withdraw_sat : null;

    document.getElementById('bd-gw-fee').textContent =
      gwFeeSat !== null ? '\u2212 ' + formatSatBoth(gwFeeSat) : '—';

    if (estNetFeeSat !== null) {
      document.getElementById('bd-net-fee-label').textContent =
        feeRate !== null ? 'Estimated BTC network fee (~' + feeRate + ' sat/vB)' : 'Estimated BTC network fee';
      document.getElementById('bd-net-fee').textContent = '\u2212 ' + formatSatBoth(estNetFeeSat);
    } else {
      document.getElementById('bd-net-fee-label').textContent = 'BTC network fee';
      document.getElementById('bd-net-fee').textContent = 'Dynamic (deducted at broadcast)';
    }

    var rawAmt = withdrawAmountInput.value.trim();
    var amtParsed = parseBtcToSat(rawAmt);
    var amtValid = false;

    if (!rawAmt) {
      withdrawAmountInput.classList.remove('is-valid', 'is-invalid');
      withdrawAmountFeedback.hidden = true;
      document.getElementById('bd-gross').textContent = '—';
      document.getElementById('bd-receive').textContent = '—';
    } else if (!amtParsed.valid) {
      withdrawAmountInput.classList.remove('is-valid');
      withdrawAmountInput.classList.add('is-invalid');
      withdrawAmountFeedback.className = 'feedback error';
      withdrawAmountFeedback.textContent = amtParsed.error;
      withdrawAmountFeedback.hidden = false;
      document.getElementById('bd-gross').textContent = '—';
      document.getElementById('bd-receive').textContent = '—';
    } else {
      var grossSat = amtParsed.sat;
      var symbol = (info && info.asset_symbol) || 'BTWTY.BTC';
      document.getElementById('bd-gross').textContent = formatSatToBtc(grossSat) + ' ' + symbol;

      var netKnown = gwFeeSat !== null && estNetFeeSat !== null;
      var estReceiveSat =
        gwFeeSat !== null ? grossSat - gwFeeSat - (estNetFeeSat || 0) : null;

      if (estReceiveSat !== null) {
        if (netKnown) {
          document.getElementById('bd-receive').textContent = '\u2248 ' + formatSatBoth(estReceiveSat);
        } else {
          document.getElementById('bd-receive').textContent =
            '\u2248 ' + formatSatToBtc(estReceiveSat) + ' BTC minus network fee';
        }
      } else {
        document.getElementById('bd-receive').textContent = '—';
      }

      if (minWithdrawSat !== null && grossSat < minWithdrawSat) {
        withdrawAmountInput.classList.remove('is-valid');
        withdrawAmountInput.classList.add('is-invalid');
        withdrawAmountFeedback.className = 'feedback error';
        withdrawAmountFeedback.textContent =
          'Below minimum withdrawal of ' + formatSatToBtc(minWithdrawSat) + ' ' + symbol + '.';
        withdrawAmountFeedback.hidden = false;
      } else if (estReceiveSat !== null && estReceiveSat < DUST_LIMIT_SAT) {
        withdrawAmountInput.classList.remove('is-valid');
        withdrawAmountInput.classList.add('is-invalid');
        withdrawAmountFeedback.className = 'feedback error';
        withdrawAmountFeedback.textContent =
          'Amount is too small after fees (net payout must be at least 546 sat).';
        withdrawAmountFeedback.hidden = false;
      } else {
        amtValid = info !== null;
        withdrawAmountInput.classList.remove('is-invalid');
        withdrawAmountInput.classList.add('is-valid');
        // A warning only: the wallet refuses an overdraft, and the balance may be a moment old
        if (state.balanceSat !== null && grossSat > state.balanceSat) {
          withdrawAmountFeedback.className = 'feedback warn';
          withdrawAmountFeedback.textContent =
            'More than the ' + formatSatToBtc(state.balanceSat) + ' ' + symbol + ' held by ' + state.balanceAccount + '.';
          withdrawAmountFeedback.hidden = false;
        } else {
          withdrawAmountFeedback.hidden = true;
        }
      }
    }

    var incompleteMsg = document.getElementById('step3-incomplete-msg');
    var instructions = document.getElementById('step3-instructions');
    if (addrValid && amtValid && info) {
      document.getElementById('tx-to').textContent = info.gateway_account || 'btwty-btc-gateway';
      document.getElementById('tx-asset').textContent = info.asset_symbol || 'BTWTY.BTC';
      document.getElementById('tx-amount').textContent = formatSatToBtc(amtParsed.sat);
      document.getElementById('tx-memo').textContent = 'btc:' + normalizedAddr;
      incompleteMsg.hidden = true;
      instructions.hidden = false;
    } else {
      incompleteMsg.hidden = false;
      instructions.hidden = true;
    }
  }

  var addrTimer = null;
  withdrawAddrInput.addEventListener('input', function () {
    clearTimeout(addrTimer);
    addrTimer = setTimeout(updateWithdrawWizard, 120);
  });
  withdrawAddrInput.addEventListener('blur', updateWithdrawWizard);
  withdrawAmountInput.addEventListener('input', updateWithdrawWizard);

  var copyFieldBtns = document.querySelectorAll('.copy-field-btn');
  for (var i = 0; i < copyFieldBtns.length; i++) {
    copyFieldBtns[i].addEventListener('click', function () {
      var targetId = this.getAttribute('data-copy-target');
      var el = document.getElementById(targetId);
      if (el && el.textContent) {
        copyText(el.textContent.trim(), this, this.getAttribute('data-copy-label'));
      }
    });
  }

  // --- Desktop account's balance (Withdraw tab) ---
  var balanceRow = document.getElementById('withdraw-balance-row');
  var balanceEl = document.getElementById('withdraw-balance');
  var maxBtn = document.getElementById('withdraw-max-btn');
  var balanceSeq = 0;

  async function loadBalance() {
    var acct = state.desktopAccount;
    var seq = ++balanceSeq;
    state.balanceSat = null;
    state.balanceAccount = acct ? acct.name : null;
    maxBtn.disabled = true;
    balanceRow.hidden = !acct || !bridge;
    if (balanceRow.hidden) {
      updateWithdrawWizard();
      return;
    }
    document.getElementById('withdraw-balance-account').textContent = acct.name;
    balanceEl.textContent = 'loading…';
    try {
      var asset = await lookupAsset();
      var accountId = acct.id || (await bridge.resolveAccount(acct.name)).id;
      var balances = await bridge.rpc('get_account_balances', [accountId, [asset.id]]);
      if (seq !== balanceSeq) return;
      var entry = Array.isArray(balances)
        ? balances.filter(function (b) { return b && b.asset_id === asset.id; })[0]
        : null;
      var sat = entry ? chainToSat(entry.amount, asset.precision) : 0;
      if (sat === null) throw new Error('Unreadable balance');
      state.balanceSat = sat;
      balanceEl.textContent = formatSatToBtc(sat) + ' ' + assetSymbol();
      maxBtn.disabled = sat <= 0;
    } catch (_) {
      if (seq !== balanceSeq) return;
      balanceEl.textContent = 'unavailable';
    }
    updateWithdrawWizard();
  }

  maxBtn.addEventListener('click', function () {
    if (state.balanceSat === null) return;
    withdrawAmountInput.value = formatSatToBtc(state.balanceSat);
    updateWithdrawWizard();
  });

  document.getElementById('retry-info-btn').addEventListener('click', function () {
    loadInfo();
    loadStatus();
    loadReserves();
  });

  var refreshReservesBtn = document.getElementById('refresh-reserves-btn');
  if (refreshReservesBtn) {
    refreshReservesBtn.addEventListener('click', function () {
      loadReserves();
    });
  }

  // Initialize
  setNetwork(state.network);
  renderReserveMeter(null, 'down');
  document.getElementById('footer-gateway').textContent = API.host || 'not configured';

  if (bridge) {
    if (bridge.embedded) {
      var poolsBtn = document.getElementById('open-pools-btn');
      poolsBtn.title = 'Open Pool Stats Lite: BTWTY.BTC pool depth and BTC Compare';
      poolsBtn.hidden = false;
      poolsBtn.addEventListener('click', function () {
        bridge.openApp('clilite');
      });
    }
    bridge.onContext(onDesktopContext);
  } else {
    renderDesktopAccount();
  }

  loadInfo();
  loadStatus();
  loadReserves();
  // Poll status and reserves only while the tab is visible; catch up when it becomes visible again
  setInterval(function () {
    if (!document.hidden) {
      loadStatus();
      loadReserves();
    }
  }, STATUS_POLL_MS);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - lastStatusAt >= STATUS_POLL_MS) {
      loadStatus();
      loadReserves();
    }
  });
})();
