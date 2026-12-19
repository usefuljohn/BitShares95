/*
 * BTS supply and top holders: a read-only page that queries public BitShares nodes.
 *
 * Supply:  get_objects(1.3.0, 2.3.0, 2.1.0) on the database API.
 *          reserve = options.max_supply - current_supply (from reserve_watch/fetch_reserve_pool.py).
 * Holders: get_asset_holders / get_asset_holders_count on the asset API
 *          (from DEXBot2 scripts/rich_list.ts). Many nodes refuse the asset API to
 *          anonymous logins, so automatic mode tries the nodes known to allow it first.
 *
 * Account tags come from labels.js: confirmed exact names, else name-pattern guesses.
 * The "Held by exchanges" tile always scans the largest holder list shown (EXCHANGE_SCAN, capped by
 * the node's limit), whatever the table shows, so the figure does not change with the Show menu.
 *
 * In the desktop (shared/b95-bridge.js): refreshes every minute while the window can be seen, and marks
 * the logged-in account's row. Node access stays on this page's own WebSocket, because the holder list is
 * on the asset API, which the desktop bridge does not pass through.
 *
 * Nothing here signs or broadcasts anything.
 */
(function () {
  'use strict';

  // Nodes known to expose asset_api to anonymous logins come first (DEXBot2 rich_list.ts);
  // the last two (from reserve_watch) are used for supply if none of the others answer.
  const NODES = [
    'wss://dex.iobanker.com/ws',
    'wss://api.dex.trading/',
    'wss://api.bitshares.dev/ws',
    'wss://api.bts.mobi/ws',
    'wss://node.bitshares.eu/ws',
    'wss://btsws.roelandp.nl/ws',
  ];
  const EXPLORER_ACCOUNT_URL = 'https://blocksights.info/#/accounts/';
  const TOP_CHOICES = [25, 50, 100];
  const DEFAULT_TOP = 25;
  const EXCHANGE_SCAN = Math.max(...TOP_CHOICES);

  const BTS_ID = '1.3.0';
  const BTS_DYNAMIC_ID = '2.3.0';
  const GLOBAL_DYNAMIC_ID = '2.1.0';
  const LOGIN_API = 1;
  const CONNECT_TIMEOUT_MS = 8000;
  const CALL_TIMEOUT_MS = 20000;
  const FALLBACK_HOLDER_LIMIT = 100; // when the node does not report api_limit_get_asset_holders
  const REFRESH_MS = 60000; // desktop auto-refresh; not more often than once a minute

  // ---------------------------------------------------------------------------
  // WebSocket JSON-RPC client
  // ---------------------------------------------------------------------------

  class RpcClient {
    constructor(url) {
      this.url = url;
      this.ws = null;
      this.nextId = 0;
      this.pending = new Map();
      this.closed = false;
    }

    connect() {
      return new Promise((resolve, reject) => {
        let settled = false;
        const settle = (fn, arg) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn(arg);
        };
        let ws;
        try {
          ws = new WebSocket(this.url);
        } catch (e) {
          reject(e);
          return;
        }
        this.ws = ws;
        const timer = setTimeout(() => {
          this.close();
          settle(reject, new Error('connection timed out'));
        }, CONNECT_TIMEOUT_MS);
        ws.onopen = () => settle(resolve);
        ws.onerror = () => settle(reject, new Error('connection failed'));
        ws.onclose = () => {
          this.closed = true;
          for (const p of this.pending.values()) p.reject(new Error('connection closed'));
          this.pending.clear();
          settle(reject, new Error('connection closed'));
        };
        ws.onmessage = (ev) => {
          let msg;
          try { msg = JSON.parse(ev.data); } catch (_) { return; }
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        };
      });
    }

    call(api, method, params) {
      if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error('connection closed'));
      }
      return new Promise((resolve, reject) => {
        const id = ++this.nextId;
        const timer = setTimeout(() => {
          if (this.pending.delete(id)) reject(new Error(method + ' timed out'));
        }, CALL_TIMEOUT_MS);
        this.pending.set(id, {
          resolve: (v) => { clearTimeout(timer); resolve(v); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
        this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'call', params: [api, method, params] }));
      });
    }

    close() {
      this.closed = true;
      try { if (this.ws) this.ws.close(); } catch (_) { /* ignore */ }
    }
  }

  // ---------------------------------------------------------------------------
  // Session: one node, with its database API id and (if allowed) asset API id
  // ---------------------------------------------------------------------------

  async function readHolderLimit(client) {
    try {
      const cfg = await client.call(LOGIN_API, 'get_config', []);
      const limit = cfg && cfg.api_limit_get_asset_holders;
      if (typeof limit === 'number' && limit > 0) return limit;
    } catch (_) { /* older nodes do not offer it */ }
    return FALLBACK_HOLDER_LIMIT;
  }

  /** Connect to the first node that allows the holder list; else keep the first node that answered. */
  async function openSession(nodeChoice) {
    const nodes = nodeChoice === 'auto' ? NODES : [nodeChoice];
    const errors = [];
    let fallback = null;
    for (const url of nodes) {
      const client = new RpcClient(url);
      try {
        await client.connect();
        await client.call(LOGIN_API, 'login', ['', '']);
        const dbApi = await client.call(LOGIN_API, 'database', []);
        if (typeof dbApi !== 'number') throw new Error('no database API');
        let assetApi = null;
        try {
          assetApi = await client.call(LOGIN_API, 'asset', []);
        } catch (_) { /* node refuses the asset API to anonymous users */ }
        if (typeof assetApi === 'number') {
          if (fallback) fallback.client.close();
          const holderLimit = await readHolderLimit(client);
          return { url, client, dbApi, assetApi, holderLimit };
        }
        errors.push(url + ': does not allow the holder list');
        if (!fallback) fallback = { url, client, dbApi, assetApi: null, holderLimit: 0 };
        else client.close();
      } catch (e) {
        errors.push(url + ': ' + e.message);
        client.close();
      }
    }
    if (fallback) return fallback;
    throw new Error('No node answered.\n' + errors.join('\n'));
  }

  // ---------------------------------------------------------------------------
  // Chain queries
  // ---------------------------------------------------------------------------

  async function fetchSupply(s) {
    const objs = await s.client.call(s.dbApi, 'get_objects', [[BTS_ID, BTS_DYNAMIC_ID, GLOBAL_DYNAMIC_ID]]);
    const asset = objs && objs[0];
    const dyn = objs && objs[1];
    const dgp = objs && objs[2];
    if (!asset || !dyn) throw new Error('The node did not return the BTS asset objects.');
    const max = BigInt(String(asset.options.max_supply));
    const current = BigInt(String(dyn.current_supply));
    return {
      symbol: asset.symbol,
      precision: Number(asset.precision),
      max,
      current,
      reserve: max - current,
      block: dgp ? dgp.head_block_number : null,
      time: dgp ? dgp.time : null,
    };
  }

  async function fetchHolders(s, top) {
    const [holders, count] = await Promise.all([
      s.client.call(s.assetApi, 'get_asset_holders', [BTS_ID, 0, top]),
      s.client.call(s.assetApi, 'get_asset_holders_count', [BTS_ID]),
    ]);
    return {
      holders: (holders || []).map((h) => ({ name: String(h.name), amount: BigInt(String(h.amount)) })),
      count: Number(count),
    };
  }

  // Formatting, labels and the exchange share live in supply-math.js (tested in Node)
  const { intFmt, exact, units, compact, pct, fmtPct, exchangeShare: shareOf } = window.SupplyMath;

  // ---------------------------------------------------------------------------
  // Rendering (chain data goes in through textContent only)
  // ---------------------------------------------------------------------------

  const $ = (id) => document.getElementById(id);
  const setText = (id, text) => { $(id).textContent = text; };

  function renderSupply(sp, url) {
    const p = sp.precision;
    const sym = sp.symbol;
    const circPct = pct(sp.current, sp.max);
    const resPct = pct(sp.reserve, sp.max);

    setText('max-v', compact(sp.max, p));
    setText('max-d', exact(sp.max, p) + ' ' + sym);
    setText('circ-v', compact(sp.current, p));
    setText('circ-d', exact(sp.current, p) + ' ' + sym);
    setText('circ-p', fmtPct(circPct, 2) + ' of max supply');
    setText('res-v', compact(sp.reserve, p));
    setText('res-d', exact(sp.reserve, p) + ' ' + sym);
    setText('res-p', fmtPct(resPct, 2) + ' of max supply');

    const circSeg = $('seg-circ');
    const resSeg = $('seg-res');
    circSeg.style.flex = (sp.current > 0n ? circPct : 0) + ' 1 0';
    resSeg.style.flex = (sp.reserve > 0n ? resPct : 0) + ' 1 0';
    circSeg.style.display = sp.current > 0n ? '' : 'none';
    resSeg.style.display = sp.reserve > 0n ? '' : 'none';
    circSeg.title = 'Circulating: ' + exact(sp.current, p) + ' ' + sym + ' (' + fmtPct(circPct, 2) + ')';
    resSeg.title = 'Reserve pool: ' + exact(sp.reserve, p) + ' ' + sym + ' (' + fmtPct(resPct, 2) + ')';
    $('split').setAttribute('aria-label',
      'Max supply split: circulating ' + fmtPct(circPct, 2) + ', reserve pool ' + fmtPct(resPct, 2));

    const parts = [];
    if (sp.block != null) parts.push('Block ' + intFmt.format(sp.block));
    if (sp.time) parts.push(String(sp.time).replace('T', ' ') + ' UTC');
    parts.push('via ' + url);
    setText('asof', parts.join(' · '));
  }

  // ---------------------------------------------------------------------------
  // Account labels (labels.js): confirmed exact names first, then name-pattern guesses
  // ---------------------------------------------------------------------------

  const labelFor = window.SupplyMath.makeLabeler(window.BTS_LABELS);

  function labelTag(lab) {
    const tag = document.createElement('span');
    tag.className = 'tag ' + (lab.confirmed ? 'tag-confirmed' : 'tag-hint');
    tag.textContent = lab.confirmed ? lab.text : lab.text + '?';
    tag.title = lab.note;
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = lab.confirmed ? ' (confirmed)' : ' (guessed from name)';
    tag.appendChild(sr);
    return tag;
  }

  const exchangeShare = (holders) => shareOf(holders, labelFor);

  function renderExchangeTile(holders, sp) {
    const p = sp.precision;
    const ex = exchangeShare(holders);
    const scope = 'the top ' + holders.length + ' holders';
    const valueEl = $('exch-v');
    valueEl.textContent = fmtPct(pct(ex.total, sp.current), 1);
    valueEl.title = exact(ex.total, p) + ' ' + sp.symbol + ' of ' + exact(sp.current, p) + ' circulating';
    if (ex.total === 0n) {
      setText('exch-d', 'No exchange-tagged accounts in ' + scope);
      setText('exch-p', ' ');
      return;
    }
    setText('exch-d', compact(ex.total, p) + ' ' + sp.symbol + ' among ' + scope);
    let how;
    if (ex.confirmed === 0n) how = 'All guessed from account names';
    else if (ex.guessed === 0n) how = 'All confirmed in labels.js';
    else how = fmtPct(pct(ex.confirmed, sp.current), 1) + ' confirmed, '
      + fmtPct(pct(ex.guessed, sp.current), 1) + ' guessed from names';
    setText('exch-p', how);
  }

  function clearExchangeTile(reason) {
    const valueEl = $('exch-v');
    valueEl.textContent = '–';
    valueEl.title = '';
    setText('exch-d', reason);
    setText('exch-p', ' ');
  }

  function showRichMessage(text) {
    const msg = $('rich-msg');
    msg.textContent = text;
    msg.hidden = false;
  }

  function renderHolders(rich, sp, requestedTop, holderLimit) {
    const body = $('rich-body');
    const p = sp.precision;
    $('rich-msg').hidden = true;
    $('rich-table').hidden = false;

    const rows = rich.holders.slice(0, requestedTop);
    const largest = rows.length ? rows[0].amount : 0n;
    let running = 0n;
    const frag = document.createDocumentFragment();

    rows.forEach((h, i) => {
      running += h.amount;
      const lab = labelFor(h.name);
      const tr = document.createElement('tr');
      tr.dataset.name = h.name;

      const rank = document.createElement('td');
      rank.className = 'num rank';
      rank.textContent = String(i + 1);

      const acct = document.createElement('td');
      const a = document.createElement('a');
      a.href = EXPLORER_ACCOUNT_URL + encodeURIComponent(h.name);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = h.name;
      acct.appendChild(a);
      if (lab) acct.appendChild(labelTag(lab));

      const barCell = document.createElement('td');
      barCell.className = 'bar-cell';
      const track = document.createElement('div');
      track.className = 'bar-track';
      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.style.width = (largest > 0n ? pct(h.amount, largest) : 0) + '%';
      track.appendChild(bar);
      barCell.appendChild(track);

      const bal = document.createElement('td');
      bal.className = 'num';
      bal.textContent = intFmt.format(Math.round(units(h.amount, p)));
      bal.title = exact(h.amount, p) + ' ' + sp.symbol;

      const share = document.createElement('td');
      share.className = 'num';
      share.textContent = fmtPct(pct(h.amount, sp.current), 2);

      const cum = document.createElement('td');
      cum.className = 'num cum';
      cum.textContent = fmtPct(pct(running, sp.current), 2);

      tr.append(rank, acct, barCell, bal, share, cum);
      frag.appendChild(tr);
    });
    body.replaceChildren(frag);
    markMine();

    // Summary line
    const sum = [];
    if (Number.isFinite(rich.count)) sum.push(intFmt.format(rich.count) + ' accounts hold ' + sp.symbol + '.');
    if (rows.length >= 10) {
      const top10 = rows.slice(0, 10).reduce((acc, h) => acc + h.amount, 0n);
      let line = 'The top 10 hold ' + fmtPct(pct(top10, sp.current), 1) + ' of circulating supply';
      if (rows.length > 10) line += ', the top ' + rows.length + ' hold ' + fmtPct(pct(running, sp.current), 1);
      sum.push(line + '.');
    }
    if (requestedTop > holderLimit) sum.push('This node lists at most ' + holderLimit + ' holders.');
    setText('rich-sum', sum.join(' ') || ' ');
  }

  function renderNoHolders(text) {
    $('rich-body').replaceChildren();
    $('rich-table').hidden = true;
    setText('rich-sum', ' ');
    showRichMessage(text);
  }

  // ---------------------------------------------------------------------------
  // Controls and loading
  // ---------------------------------------------------------------------------

  let session = null;
  let loading = false;

  function dropSession() {
    if (session) session.client.close();
    session = null;
  }

  function sessionUsable(choice) {
    return session && session.choice === choice && !session.client.closed;
  }

  async function fetchAll(choice, top) {
    if (!sessionUsable(choice)) {
      dropSession();
      session = await openSession(choice);
      session.choice = choice;
    }
    const s = session;
    const supply = await fetchSupply(s);
    let rich = null;
    let richError = null;
    if (s.assetApi != null) {
      try {
        rich = await fetchHolders(s, Math.min(Math.max(top, EXCHANGE_SCAN), s.holderLimit));
      } catch (e) {
        richError = 'The node refused the holder list: ' + e.message;
      }
    } else {
      richError = choice === 'auto'
        ? 'None of the nodes that answered allows the holder list right now. Try Refresh later.'
        : 'This node does not allow the holder list. Choose Automatic or another node.';
    }
    return { url: s.url, holderLimit: s.holderLimit, supply, rich, richError };
  }

  function setBusy(busy) {
    $('main').classList.toggle('is-loading', busy);
    $('refresh').disabled = busy;
    $('node').disabled = busy;
    $('top').disabled = busy;
    $('refresh').textContent = busy ? 'Loading…' : 'Refresh';
  }

  async function load() {
    if (loading) return;
    loading = true;
    setBusy(true);
    $('error').hidden = true;
    const choice = $('node').value;
    const top = Number($('top').value);
    try {
      let data;
      const reused = sessionUsable(choice);
      try {
        data = await fetchAll(choice, top);
      } catch (e) {
        if (!reused) throw e;
        dropSession(); // the kept connection went stale: retry once on a fresh one
        data = await fetchAll(choice, top);
      }
      renderSupply(data.supply, data.url);
      if (data.rich) {
        renderHolders(data.rich, data.supply, top, data.holderLimit);
        renderExchangeTile(data.rich.holders, data.supply);
      } else {
        renderNoHolders(data.richError);
        clearExchangeTile('Needs the holder list, which this node refuses');
      }
      $('main').classList.remove('is-empty');
    } catch (e) {
      dropSession();
      setText('error-text', e.message);
      $('error').hidden = false;
      if ($('main').classList.contains('is-empty')) setText('asof', 'Not connected');
    } finally {
      loading = false;
      setBusy(false);
    }
  }

  function initControls() {
    const nodeSel = $('node');
    const params = new URLSearchParams(location.search);
    const custom = params.get('node');
    const options = [['auto', 'Automatic']].concat(NODES.map((u) => [u, u.replace(/^wss:\/\//, '')]));
    if (custom && /^wss?:\/\/[^\s]+$/i.test(custom) && !NODES.includes(custom)) options.push([custom, custom]);
    for (const [value, label] of options) nodeSel.add(new Option(label, value));
    nodeSel.value = custom && options.some(([v]) => v === custom) ? custom : 'auto';

    const topSel = $('top');
    for (const n of TOP_CHOICES) topSel.add(new Option('Top ' + n, String(n)));
    const wantTop = Number(params.get('top'));
    topSel.value = String(TOP_CHOICES.includes(wantTop) ? wantTop : DEFAULT_TOP);

    nodeSel.addEventListener('change', () => { dropSession(); load(); });
    topSel.addEventListener('change', load);
    $('refresh').addEventListener('click', load);
  }

  // The desktop's logged-in account, highlighted when it is in the list
  let myAccount = null;

  function markMine() {
    for (const tr of $('rich-body').rows) {
      const mine = myAccount != null && tr.dataset.name === myAccount;
      tr.classList.toggle('is-mine', mine);
      if (mine) tr.title = 'The account logged in on the desktop'; else tr.removeAttribute('title');
    }
  }

  initControls();
  load();

  const bridge = window.B95;
  if (bridge) {
    setInterval(() => { if (bridge.visible()) load(); }, REFRESH_MS);
    bridge.onContext((ctx) => {
      myAccount = ctx && ctx.account ? ctx.account.name : null;
      markMine();
    });
  }
})();
