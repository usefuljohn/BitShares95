/*
 * BTS Supply: the pure parts (formatting, percentages, account labels, exchange share), kept apart
 * from the page so a Node test can load them: node tests/test_bts_supply.js
 *
 * Amounts are BigInt in the smallest unit (5 decimals for BTS) and only divided for display.
 */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = lib;
  } else {
    root.SupplyMath = lib;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const intFmt = new Intl.NumberFormat('en-US');

  /** Exact decimal string with thousands separators, e.g. 1234567890n, 5 → "12,345.67890". */
  function exact(raw, precision) {
    const neg = raw < 0n;
    const abs = neg ? -raw : raw;
    const d = 10n ** BigInt(precision);
    const whole = intFmt.format(abs / d);
    const frac = precision > 0 ? '.' + (abs % d).toString().padStart(precision, '0') : '';
    return (neg ? '-' : '') + whole + frac;
  }

  function units(raw, precision) {
    return Number(raw) / 10 ** precision;
  }

  /** Short form for tiles: 3.600B, 12.3M, 4.5K, 999. */
  function compact(raw, precision) {
    const v = units(raw, precision);
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(3) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(0);
  }

  /** a / b as a percentage (Number), computed on BigInts so large values stay exact. */
  function pct(a, b) {
    if (b === 0n) return 0;
    return Number((a * 10000000n) / b) / 100000;
  }

  function fmtPct(p, digits) {
    if (p > 0 && p < 10 ** -digits) return '<' + (10 ** -digits).toFixed(digits) + '%';
    return p.toFixed(digits) + '%';
  }

  const HINT_NOTE = 'Guessed from the account name only. Anyone can register a name like this.';

  /**
   * labelFor(name) over a labels object shaped like labels.js: confirmed exact names first, then
   * brand patterns, then the generic wallet-word pattern. Returns null for an untagged name.
   */
  function makeLabeler(labels) {
    const L = labels || {};
    const confirmed = L.confirmed || {};
    const hints = Array.isArray(L.hints) ? L.hints : [];
    return function labelFor(name) {
      if (Object.prototype.hasOwnProperty.call(confirmed, name)) {
        const c = confirmed[name];
        return { text: c.label, kind: c.kind || 'exchange', confirmed: true, note: c.source || 'Confirmed in labels.js' };
      }
      for (const [pattern, label] of hints) {
        if (pattern.test(name)) return { text: label, kind: 'exchange', confirmed: false, note: HINT_NOTE };
      }
      if (L.genericHint && L.genericHint.test(name)) {
        return { text: 'Exchange', kind: 'exchange', confirmed: false, note: HINT_NOTE };
      }
      return null;
    };
  }

  /** Exchange-tagged balances in a holder list, split into confirmed and guessed tags. */
  function exchangeShare(holders, labelFor) {
    let confirmed = 0n;
    let guessed = 0n;
    for (const h of holders) {
      const lab = labelFor(h.name);
      if (!lab || lab.kind !== 'exchange') continue;
      if (lab.confirmed) confirmed += h.amount;
      else guessed += h.amount;
    }
    return { confirmed, guessed, total: confirmed + guessed };
  }

  return { intFmt, exact, units, compact, pct, fmtPct, makeLabeler, exchangeShare, HINT_NOTE };
});
