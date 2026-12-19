/*
 * Account labels for the holder list. Edit this file to add or correct labels.
 *
 * confirmed: exact account names you have checked, for example on the exchange's own BTS deposit page.
 *            Shown as a solid tag. Give each one a source so the next reader knows why it is trusted.
 *            kind 'exchange' counts towards the "held by exchanges" figure; any other kind does not.
 *
 * hints:     patterns matched against the account name. Anyone can register a name containing an
 *            exchange brand, so a match is only a guess: it shows as an outlined tag ending in "?".
 *            Patterns are the CEX_BRANDS list from DEXBot2 scripts/bts_distribution.ts.
 *
 * genericHint: names that look like an exchange wallet without naming a brand ("Exchange?").
 */
(function (root) {
const LABELS = {
  confirmed: {
    // 'example-deposit-account': { label: 'Gate', kind: 'exchange', source: 'Gate BTS deposit page, checked YYYY-MM-DD' },
    'null-account': {
      label: 'Unspendable',
      kind: 'system',
      source: 'Reserved chain account 1.2.3. Nobody holds its keys, so BTS sent here cannot be moved.',
    },
  },

  hints: [
    [/mexc|mxccom|\bmxc\b/i, 'MEXC'],
    [/gate-?io|\bgate\b/i, 'Gate'],
    [/poloniex|\bpolo\b/i, 'Poloniex'],
    [/huobi/i, 'Huobi'],
    [/binance/i, 'Binance'],
    [/\bokx\b|\bokex\b/i, 'OKX'],
    [/kucoin/i, 'KuCoin'],
    [/bybit/i, 'Bybit'],
    [/bitget/i, 'Bitget'],
    [/bittrex/i, 'Bittrex'],
    [/upbit/i, 'Upbit'],
    [/bithumb/i, 'Bithumb'],
    [/coinbase/i, 'Coinbase'],
    [/kraken/i, 'Kraken'],
    [/bitfinex/i, 'Bitfinex'],
    [/bitstamp/i, 'Bitstamp'],
    [/bitmart/i, 'BitMart'],
    [/lbank/i, 'LBank'],
    [/probit/i, 'ProBit'],
    [/ascendex|bitmax/i, 'AscendEX'],
    [/coinex/i, 'CoinEx'],
    [/coinspot/i, 'CoinSpot'],
    [/hitbtc/i, 'HitBTC'],
    [/\baex\b/i, 'AEX'],
    [/\bexx/i, 'EXX'],
    [/exmo/i, 'EXMO'],
    [/bitso\b/i, 'Bitso'],
    [/wazirx/i, 'WazirX'],
    [/zebpay/i, 'Zebpay'],
    [/gemini/i, 'Gemini'],
    [/bitpanda/i, 'Bitpanda'],
    [/crypto\.?com/i, 'Crypto.com'],
    [/luno/i, 'Luno'],
    [/btcturk/i, 'BTC Turk'],
    [/tokocrypto/i, 'Tokocrypto'],
    [/indodax/i, 'Indodax'],
    [/\bvalr\b/i, 'VALR'],
  ],

  genericHint: /(^|[-_.\s])(exchange|cex|hot-?wallet|cold-?wallet|deposit|withdrawal|payout|transfers?)([-_.\s]|$)/i,
};

  // The page reads window.BTS_LABELS; tests/test_bts_supply.js loads it with require().
  if (typeof module === 'object' && module.exports) module.exports = LABELS;
  else root.BTS_LABELS = LABELS;
})(typeof self !== 'undefined' ? self : this);
