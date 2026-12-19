// BitShares95 app registry and tier settings, shared by the desktop (index.html) and the
// phone page (mobile.html). Load it before either page's own script; it only declares constants.
//
// build_public.py rewrites this file for the public copy: it keeps only the APPS entries marked
// `public: true` (and their icons) and cuts the personal-only blocks (Executive whitelist names and
// the token gate's password hash).

const DESKTOP_NAME = 'BitShares95';
const DESKTOP_VERSION = '1.1';

// =========================================================================
// APPS: every desktop icon, start menu entry and window comes from here, and so does each
// row of the phone page's app list (mobile.html).
//
// To add a standalone HTML app, add one entry:
//   { id: 'myapp', title: 'My App', emoji: '🚀', icon: ICONS.generic,
//     src: 'my-app/index.html', size: [880, 580] }
//
// Fields:
//   id          unique key (window id is "win-<id>")
//   title       icon label, start menu and taskbar text
//   windowTitle title bar text (defaults to title)
//   emoji       small icon for title bar, taskbar and start menu
//   icon        32x32 SVG markup for the desktop icon
//   src         HTML app loaded in a window (iframe)
//   url         external link opened in a new browser tab instead
//   template    id of a <template> for built-in windows
//   size        [width, height] default window size; height 'auto' fits content
//   resizable   default true; false also hides maximize
//   dialog      only a close button, never in the taskbar
//   desktop     false hides the desktop icon
//   menu        start menu group: 'pools' | 'credit' | 'builders' | 'portfolio' | 'games' | 'links' | 'system' | false
//   status      [left, right] status bar text for src apps
//   server      true: needs server.py (shown only when its API answers, so a
//               public copy on a plain web host leaves it out)
//   public      true: include this src app in the public copy (build_public.py
//               drops every other src app's entry, icon and folder there)
//
// Apps can include shared/b95-bridge.js to read the logged-in account,
// use the desktop's node connection and raise notifications.
// =========================================================================
const ICONS = {
  microdex: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="3" width="28" height="22" rx="2" fill="#202020" stroke="#000" stroke-width="1.5"/>
    <rect x="4" y="5" width="24" height="18" fill="#050505"/>
    <polyline points="6,18 12,12 18,15 26,7" fill="none" stroke="#00FF88" stroke-width="2"/>
    <rect x="6" y="8" width="4" height="3" fill="#00E5FF"/>
    <path d="M12 25h8v3h-8z" fill="#808080"/>
    <line x1="8" y1="28" x2="24" y2="28" stroke="#000" stroke-width="2"/></svg>`,
  pools: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="3" y="4" width="26" height="24" rx="2" fill="#1E293B" stroke="#000" stroke-width="1.5"/>
    <circle cx="16" cy="15" r="9" fill="#00A4E4" stroke="#FFF" stroke-width="1"/>
    <path d="M9 16c2-3 4 3 7 0s5 3 7 0" stroke="#FFF" stroke-width="1.5" fill="none"/>
    <rect x="6" y="21" width="5" height="5" fill="#38BDF8"/>
    <rect x="13" y="19" width="5" height="7" fill="#60A5FA"/>
    <rect x="20" y="17" width="5" height="9" fill="#22C55E"/></svg>`,
  node: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="3" y="5" width="26" height="18" rx="1" fill="#C0C0C0" stroke="#000" stroke-width="1.5"/>
    <rect x="6" y="8" width="20" height="12" fill="#000"/>
    <path d="M13 23h6v4h-6z" fill="#808080"/>
    <line x1="9" y1="27" x2="23" y2="27" stroke="#000" stroke-width="2"/>
    <path d="M10 14l6-4v3h4v2h-4v3l-6-4z" fill="#00FF00"/></svg>`,
  creditflow: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0F172A" stroke="#000" stroke-width="1.5"/>
    <polygon points="16,6 5,12 27,12" fill="#E2E8F0" stroke="#000" stroke-width="1"/>
    <rect x="7" y="13" width="3" height="9" fill="#94A3B8" stroke="#000" stroke-width="0.75"/>
    <rect x="12" y="13" width="3" height="9" fill="#94A3B8" stroke="#000" stroke-width="0.75"/>
    <rect x="17" y="13" width="3" height="9" fill="#94A3B8" stroke="#000" stroke-width="0.75"/>
    <rect x="22" y="13" width="3" height="9" fill="#94A3B8" stroke="#000" stroke-width="0.75"/>
    <rect x="4" y="22" width="24" height="3" fill="#E2E8F0" stroke="#000" stroke-width="1"/>
    <circle cx="16" cy="9.5" r="1.5" fill="#38BDF8"/>
  </svg>`,
  flash: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#111827" stroke="#000" stroke-width="1.5"/>
    <rect x="5" y="20" width="5" height="7" fill="#F97316"/>
    <rect x="11" y="16" width="5" height="11" fill="#FB923C"/>
    <rect x="17" y="12" width="5" height="15" fill="#FDBA74"/>
    <path d="M21 3l-8 12h5l-3 10 10-14h-5l3-8z" fill="#FACC15" stroke="#000" stroke-width="1"/>
  </svg>`,
  clilite: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="3" width="28" height="26" rx="2" fill="#111827" stroke="#000" stroke-width="1.5"/>
    <rect x="2" y="3" width="28" height="5" fill="#F59E0B"/>
    <text x="6" y="7.3" font-size="4.5" font-family="sans-serif" font-weight="bold" fill="#111827">₿</text>
    <rect x="5" y="11" width="22" height="3" fill="#1E293B"/>
    <rect x="5" y="16" width="22" height="3" fill="#1E293B"/>
    <rect x="5" y="21" width="22" height="3" fill="#1E293B"/>
    <rect x="5" y="11" width="14" height="3" fill="#34D399"/>
    <rect x="5" y="16" width="9" height="3" fill="#38BDF8"/>
    <rect x="5" y="21" width="5" height="3" fill="#FBBF24"/>
  </svg>`,
  lprouter: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0A1628" stroke="#000" stroke-width="1.5"/>
    <circle cx="8" cy="12" r="4.5" fill="#0055AA" stroke="#00E5FF" stroke-width="1"/>
    <circle cx="24" cy="20" r="4.5" fill="#007A44" stroke="#00FF88" stroke-width="1"/>
    <circle cx="16" cy="16" r="3.5" fill="#995500" stroke="#FFB300" stroke-width="1"/>
    <path d="M12 14l2.5 1.5M18 17.5l3.5 2" stroke="#00E5FF" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M21 19.5l-2 -3" stroke="#00FF88" stroke-width="1.2" stroke-linecap="round"/>
  </svg>`,
  pooltool: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0A1628" stroke="#000" stroke-width="1.5"/>
    <path d="M4 26V18h3v-3h3v-3h3v-2h2.5V26z" fill="rgba(34,197,94,0.3)" stroke="#22C55E" stroke-width="1"/>
    <path d="M16.5 26V24h3v-2h3v-3h3v-3H28V26z" fill="rgba(239,68,68,0.3)" stroke="#EF4444" stroke-width="1"/>
    <path d="M4 6Q12 20 15.5 25" stroke="#22C55E" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <path d="M28 8Q20 20 16.5 25" stroke="#EF4444" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <line x1="16" y1="5" x2="16" y2="27" stroke="#FFB300" stroke-width="0.9" stroke-dasharray="1.5 1.5"/>
  </svg>`,
  gateway: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0B1320" stroke="#000" stroke-width="1.5"/>
    <path d="M5 26V13a11 9 0 0 1 22 0v13" fill="none" stroke="#94A3B8" stroke-width="2.5"/>
    <rect x="4" y="25" width="24" height="3" fill="#475569"/>
    <circle cx="11" cy="17" r="3.5" fill="#23292F" stroke="#00E5FF" stroke-width="1"/>
    <circle cx="21" cy="17" r="3.5" fill="#1E1E3F" stroke="#FACC15" stroke-width="1"/>
    <path d="M14.5 17h3" stroke="#00FF88" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M16 21v3M14.5 22.5l1.5 1.5 1.5-1.5" stroke="#00FF88" stroke-width="1.2" stroke-linecap="round" fill="none"/>
  </svg>`,
  btssupply: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0B0F1A" stroke="#000" stroke-width="1.5"/>
    <circle cx="16" cy="13" r="8" fill="#E76624" stroke="#000" stroke-width="0.75"/>
    <path d="M16 13V5a8 8 0 1 1-7.6 10.5z" fill="#338CED" stroke="#000" stroke-width="0.75" stroke-linejoin="round"/>
    <rect x="6" y="24" width="16" height="2.5" fill="#338CED"/>
    <rect x="22.5" y="24" width="3.5" height="2.5" fill="#E76624"/>
  </svg>`,
  btcgateway: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0F172A" stroke="#000" stroke-width="1.5"/>
    <circle cx="10" cy="11.5" r="6" fill="#F7931A" stroke="#000" stroke-width="0.75"/>
    <text x="10" y="14.6" font-size="8.5" text-anchor="middle" font-family="sans-serif" font-weight="bold" fill="#FFF">₿</text>
    <path d="M17.5 9.5L22.5 6l5 3.5z" fill="#88C0D0" stroke="#000" stroke-width="0.5"/>
    <rect x="18.5" y="10.5" width="1.8" height="5" fill="#D8DEE9"/>
    <rect x="21.6" y="10.5" width="1.8" height="5" fill="#D8DEE9"/>
    <rect x="24.7" y="10.5" width="1.8" height="5" fill="#D8DEE9"/>
    <rect x="17.5" y="15.5" width="10" height="1.5" fill="#88C0D0"/>
    <path d="M6 21.5h18M21 19.5l3 2-3 2" stroke="#00FF88" stroke-width="1.5" stroke-linecap="round" fill="none"/>
    <path d="M26 26.5H8M11 24.5l-3 2 3 2" stroke="#FACC15" stroke-width="1.5" stroke-linecap="round" fill="none"/>
  </svg>`,
  iobpps: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0C1424" stroke="#000" stroke-width="1.5"/>
    <polyline points="5,22 12,16 18,19 27,9" fill="none" stroke="#34D399" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="27" cy="9" r="2" fill="#60A5FA"/>
    <circle cx="12" cy="16" r="1.5" fill="#88C0D0"/>
    <path d="M5 26h22" stroke="#1E2D45" stroke-width="1.5" stroke-linecap="round"/>
    <text x="7" y="12" font-size="5" font-family="monospace" font-weight="bold" fill="#88C0D0">PPS</text>
  </svg>`,
  generic: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="4" y="4" width="24" height="24" rx="4" fill="#3b4252" stroke="#000" stroke-width="1.5"/>
    <circle cx="16" cy="16" r="6" fill="#00FF88"/></svg>`,
  gatewayboard: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#07080B" stroke="#000" stroke-width="1.5"/>
    <rect x="4" y="4" width="24" height="24" fill="#0D0F14" stroke="#1F2533" stroke-width="0.75"/>
    <path d="M7 16h4l2-3 2 6 2-6 2 6 2-3h4" stroke="#475569" stroke-width="0.8" stroke-dasharray="1 1"/>
    <circle cx="8" cy="16" r="3.5" fill="#181D28" stroke="#E2E8F0" stroke-width="0.8"/>
    <text x="8" y="18.5" font-size="5" text-anchor="middle" font-family="sans-serif" font-weight="bold" fill="#FFF">₿</text>
    <circle cx="13.5" cy="16" r="1.5" fill="#000" stroke="#64748B" stroke-width="0.6"/>
    <circle cx="18.5" cy="16" r="1.5" fill="#000" stroke="#64748B" stroke-width="0.6"/>
    <circle cx="24" cy="16" r="3.5" fill="#181D28" stroke="#E2E8F0" stroke-width="0.8"/>
    <text x="24" y="18" font-size="4" text-anchor="middle" font-family="sans-serif" font-weight="bold" fill="#FFF">Au</text>
    <path d="M7 24h18m-4-2l3 2-3 2" stroke="#FFF" stroke-width="1" fill="none" stroke-linecap="round"/>
  </svg>`,
  marginguard: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0C1424" stroke="#000" stroke-width="1.5"/>
    <path d="M16 5l9 3.5v6.5c0 5.5-3.8 9.6-9 11.5-5.2-1.9-9-6-9-11.5V8.5z" fill="#2B4C7E" stroke="#88C0D0" stroke-width="1"/>
    <path d="M11 17h3l1.5-4 2 7 1.5-3h2" stroke="#FBBF24" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`,
  transfer: `<svg width="34" height="34" viewBox="0 0 32 32" fill="none">
    <rect x="2" y="2" width="28" height="28" rx="2" fill="#0C1424" stroke="#000" stroke-width="1.5"/>
    <rect x="4" y="4" width="24" height="24" rx="1.5" fill="#111827" stroke="#1E2D45" stroke-width="0.75"/>
    <circle cx="9" cy="11" r="3.5" fill="#2B4C7E" stroke="#88C0D0" stroke-width="0.8"/>
    <path d="M14 11h11m-3-3l3 3-3 3" stroke="#88C0D0" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="23" cy="21" r="3.5" fill="#0D9488" stroke="#34D399" stroke-width="0.8"/>
    <path d="M18 21H7m3-3l-3 3 3 3" stroke="#34D399" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`,
};

const APPS = [
  { id: 'flash', title: 'FlashCascade', windowTitle: 'FlashCascade - Unified Leverage & Credit Deal Suite', emoji: '⚡',
    icon: ICONS.flash, src: 'flash-cascade/index.html', size: [1000, 680], menu: 'builders',
    status: ['flash-cascade/index.html', 'XRP & BTC Shorts · Cascade (XRP · BTC · USDT · XLM LP) · Refinance · Twentix · MPA · USDC · XAUT · Flash Funds'], public: true },
  { id: 'microdex', title: 'microDEX', windowTitle: 'microDEX v1.1.0 - Retro BitShares DEX Terminal', emoji: '📊',
    icon: ICONS.microdex, src: 'microdex-retro/index.html', size: [880, 580], menu: 'pools',
    status: ['microdex-retro/index.html', 'Retro DEX Terminal'], public: true },
  { id: 'pools', title: 'Pools Tracker', windowTitle: 'BitShares Pools TVL & Beet Tracker', emoji: '🌊',
    icon: ICONS.pools, src: 'beet-pools-tracker/index.html', size: [880, 580], menu: 'pools',
    status: ['beet-pools-tracker/index.html', 'Liquidity Pool TVL & Swaps'], public: true },
  { id: 'creditflow', title: 'CreditFlow', windowTitle: 'BitShares95 CreditFlow - Global TVL & Collateral Tracker', emoji: '🏦',
    icon: ICONS.creditflow, src: 'bitshares-creditflow/index.html', size: [960, 620], menu: 'credit',
    status: ['bitshares-creditflow/index.html', 'Credit Offers & Collateral'], public: true },
  { id: 'marginguard', title: 'Margin Guard', windowTitle: 'Margin Guard - Collateral Top-Up for Your Margin Positions (Op 3)', emoji: '🛡',
    icon: ICONS.marginguard, src: 'margin-guard/index.html', size: [1000, 680], menu: 'builders',
    status: ['margin-guard/index.html', 'Your BTS-backed margin positions · Spread liquid BTS as collateral · Op 3'], public: true },
  { id: 'clilite', title: 'Pool Stats Lite', windowTitle: 'Pool Stats Lite - BTC Depth & LP Valuation', emoji: '📋',
    icon: ICONS.clilite, src: 'cli-lite/index.html', size: [960, 620], menu: 'pools',
    status: ['cli-lite/index.html', 'BTC Pool Depth · BTC Compare · Swap & Deposit Tx'], public: true },
  { id: 'gatewayboard', title: 'Gateway Board', windowTitle: 'Gateway Board - Pool Price Boards & Swap Terminal', emoji: '⚡',
    icon: ICONS.gatewayboard, src: 'gateway-board/index.html', size: [1000, 680], menu: 'pools',
    status: ['gateway-board/index.html', 'XRP·USDT · XRP·BTC · BTC·XAUT Boards & Swap Terminal'], public: true },
  { id: 'lprouter', title: 'LP Router', windowTitle: 'LP Compound Router - Multi-Hop Swap Terminal', emoji: '🔀',
    icon: ICONS.lprouter, src: 'lp-router/index.html', size: [980, 640], menu: 'pools',
    status: ['lp-router/index.html', 'Compound AMM Swaps across Hubs'], public: true },
  { id: 'pooltool', title: 'PoolTool', windowTitle: 'PoolTool - LP vs Order Book Depth', emoji: '📐',
    icon: ICONS.pooltool, src: 'pool-tool/index.html', size: [840, 800], menu: 'pools',
    status: ['pool-tool/index.html', 'Pool vs Order Book · TWENTIX · USDT · XRP · XLM · BTC · Ops 1/61/63'], public: true },
  { id: 'gateway', title: 'ioBanker Gateway', windowTitle: 'ioBanker Gateway - XRP & XLM Deposit Bridge', emoji: '🌉',
    icon: ICONS.gateway, src: 'gateway/index.html', size: [880, 640], menu: 'portfolio',
    status: ['gateway/index.html', 'IOB.XRP · IOB.XLM Deposit Tags'], public: true },
  { id: 'btcgateway', title: 'BTWTY.BTC Gateway', windowTitle: 'BTWTY.BTC Gateway - Bitcoin Reserves, Deposits & Withdrawals', emoji: '₿',
    icon: ICONS.btcgateway, src: 'btc-gateway/index.html', size: [880, 680], menu: 'portfolio',
    status: ['btc-gateway/index.html', 'BTWTY.BTC Reserves · BTC Deposit Address · Withdrawal Memo'], public: true },
  { id: 'btssupply', title: 'BTS Supply', windowTitle: 'BTS Supply - Reserve Pool & Top Holders', emoji: '🧮',
    icon: ICONS.btssupply, src: 'bts-supply/index.html', size: [960, 680], menu: 'portfolio',
    status: ['bts-supply/index.html', 'Max · Circulating · Reserve · Held by exchanges · Rich list'], public: true },
  { id: 'iobpps', title: 'ioBanker LP PPS', windowTitle: 'ioBanker LP PPS & Annualized Yield - BTS/IOB.XRP & BTS/IOB.XLM', emoji: '📈',
    icon: ICONS.iobpps, src: 'gateway/pps.html', size: [960, 660], menu: 'pools',
    status: ['gateway/pps.html', 'ioBanker LP Price Per Share & Annualized Yield'], public: true },
  { id: 'transfer', title: 'Transfer', windowTitle: 'Transfer - BitShares Asset Transfer (Op 0)', emoji: '⇄',
    icon: ICONS.transfer, src: 'asset-transfer/index.html', size: [680, 640], menu: 'portfolio',
    status: ['asset-transfer/index.html', 'BitShares Asset Transfer · Op 0 · BeetVault'], public: true },
  { id: 'node', title: 'Node Status', windowTitle: 'BitShares Node Connectivity', emoji: '🔄',
    icon: ICONS.node, template: 'tpl-node', size: [380, 'auto'], resizable: false, menu: 'system',
    onCreate: () => { document.getElementById('btn-reconnect-node').addEventListener('click', connectNode); renderNodeStatus(); } },
  { id: 'about', title: `About ${DESKTOP_NAME}`, windowTitle: `About ${DESKTOP_NAME}`, emoji: 'ℹ️',
    template: 'tpl-about', size: [340, 'auto'], resizable: false, dialog: true, desktop: false, menu: false,
    onCreate: () => setupAbout() }, // setupAbout is defined in index.html, after this file
];
const APP_BY_ID = Object.fromEntries(APPS.map(a => [a.id, a]));

// =========================================================================
// Whitelist & Desktop Tiers (Public vs. Executive)
// =========================================================================
// Account names that get the Executive desktop. The public copy has none: build_public.py cuts the
// names and refuses to build if any are left.
const EXECUTIVE_WHITELIST = new Set([
]);
const SYSTEM_IDS = new Set(['node', 'about']);
const UNLOCKED_KEY = 'b95-unlocked';

// =========================================================================
// Token gate: the second way into the Executive tier, for accounts not on the whitelist.
// Needs the access password plus 1,000,000 liquid BTS on the account typed in. Nothing is
// signed, so anyone with the password and a big holder's name gets in: this filters the
// desktop, it does not secure it. checkTokenGate() is the one place to swap in a signed
// Beet challenge later.
// =========================================================================
const TOKEN_GATE = {
  assetId: '1.3.0',               // BTS
  precision: 5,                   // 1 BTS = 100,000 base units
  minBase: 100_000_000_000n,      // 1,000,000 BTS
  passwordSha256: '',             // empty turns the gate off; the public copy always ships it empty
};
const tokenGateOn = () => /^[0-9a-f]{64}$/.test(TOKEN_GATE.passwordSha256);

const isWhitelisted = (name) => EXECUTIVE_WHITELIST.has(String(name || '').trim().toLowerCase());
