/**
 * Gateway Board configurations. index.html draws one tab per board, in this order (#<key> opens one).
 *
 * A board trades its base asset (route[0]) against its quote asset (route[last]) through the pools
 * between neighbouring route assets: BUY spends quote for base, SELL sells base for quote, both as
 * one all-or-nothing transaction of chained liquidity_pool_exchange (op 63) operations.
 *
 *   sub            line under the page title
 *   appName        name BeetVault shows for the request
 *   tab            the board's tab label
 *   route          asset keys from SWAP_ASSETS, base first, quote last
 *   pools          pool ids between route[i] and route[i+1]
 *   filePrefix     name of the downloaded BeetVault request file
 *
 * Quick amounts, the size the ask / bid / spread are quoted for, and price decimals aren't set here:
 * index.html takes them from the live reserves.
 */
(function (root) {
  'use strict';

  // precision: chain decimals. dp: decimals shown for amounts. short: the label used in the UI.
  const SWAP_ASSETS = {
    BTS:     { id: '1.3.0',    symbol: 'BTS',       short: 'BTS',     precision: 5, dp: 4 },
    BTC:     { id: '1.3.6637', symbol: 'BTWTY.BTC', short: 'BTC',     precision: 8, dp: 8 },
    EOS:     { id: '1.3.6268', symbol: 'BTWTY.EOS', short: 'EOS',     precision: 4, dp: 4 },
    XRP:     { id: '1.3.5537', symbol: 'IOB.XRP',   short: 'XRP',     precision: 4, dp: 4 },
    XLM:     { id: '1.3.6444', symbol: 'IOB.XLM',   short: 'XLM',     precision: 4, dp: 4 },
    TWENTIX: { id: '1.3.3291', symbol: 'TWENTIX',   short: 'TWENTIX', precision: 5, dp: 5 },
  };

  const SWAP_BOARDS = {
    'xrp-btc': {
      sub: 'AMM Relative Ratio Price Board & 2-Op Swap Bundler',
      appName: 'XRP·BTC Board',
      tab: 'XRP·BTC',
      route: ['XRP', 'BTS', 'BTC'],
      pools: ['1.19.133', '1.19.539'],
      filePrefix: 'xrp-btc-swap',
    },
    'xlm-btc': {
      sub: 'AMM Relative Ratio Price Board & 2-Op Swap Bundler',
      appName: 'XLM·BTC Board',
      tab: 'XLM·BTC',
      route: ['XLM', 'BTS', 'BTC'],
      pools: ['1.19.399', '1.19.539'],
      filePrefix: 'xlm-btc-swap',
    },
    // Through TWENTIX: on 2026-12-23 its EOS pool held 2,216 EOS, the BTS / BTWTY.EOS pool (1.19.277) 78
    'eos-btc': {
      sub: 'AMM Relative Ratio Price Board & 2-Op Swap Bundler',
      appName: 'EOS·BTC Board',
      tab: 'EOS·BTC',
      route: ['EOS', 'TWENTIX', 'BTC'],
      pools: ['1.19.273', '1.19.540'],
      filePrefix: 'eos-btc-swap',
    },
    'xlm-xrp': {
      sub: 'AMM Relative Ratio Price Board & 2-Op Swap Bundler',
      appName: 'XLM·XRP Board',
      tab: 'XLM·XRP',
      route: ['XLM', 'BTS', 'XRP'],
      pools: ['1.19.399', '1.19.133'],
      filePrefix: 'xlm-xrp-swap',
    },
  };

  root.SWAP_ASSETS = SWAP_ASSETS;
  root.SWAP_BOARDS = SWAP_BOARDS;
  if (typeof module === 'object' && module.exports) module.exports = { SWAP_ASSETS, SWAP_BOARDS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
