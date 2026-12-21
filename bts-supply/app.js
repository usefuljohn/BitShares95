/*
 * BTS supply, top holders and vote tickets: a read-only page that queries public BitShares nodes.
 *
 * Supply:  get_objects(1.3.0, 2.3.0, 2.1.0) on the database API.
 *          reserve = options.max_supply - current_supply (from reserve_watch/fetch_reserve_pool.py).
 * Holders: get_asset_holders / get_asset_holders_count on the asset API
 *          (from DEXBot2 scripts/rich_list.ts). Many nodes refuse the asset API to
 *          anonymous logins, so automatic mode tries the nodes known to allow it first.
 * Tickets: list_tickets on the database API, paged by ticket id (1.18.x) until every open ticket
 *          is read; account names via get_objects. Each ticket's `value` is its voting weight as
 *          the chain computes it (bitshares-core ticket_object.hpp): locked BTS x2 (180 days),
 *          x4 (360 days), x8 (720 days); forever tickets start at x8 and fall to 0 over two years.
 *
 * Top holders are ranked by total = active (liquid) balance + BTS in tickets: see rankByTotal.
 *
 * Account tags come from labels.js: confirmed exact names, else name-pattern guesses.
 * The "Held by exchanges" tile always scans the largest holder list shown (EXCHANGE_SCAN, capped by
 * the node's limit), whatever the table shows, so the figure does not change with the Show menu.
 *
 * In the desktop (shared/b95-bridge.js): refreshes every minute while the window can be seen, and marks
 * the logged-in account's rows. Node access stays on this page's own WebSocket, because the holder list is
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
  const FALLBACK_TICKET_LIMIT = 100; // when the node does not report api_limit_get_tickets
  const MAX_TICKET_PAGES = 200; // stop paging here and say the totals are partial (531 tickets on 2026-12-20)
  const ACCOUNT_BATCH = 100; // account ids per get_objects call when looking up names

  const REFRESH_MS = 60000; // desktop auto-refresh; not more often than once a minute

  // Formatting, labels, exchange share, ticket totals and the ranking by total live in supply-math.js
  // (tested in Node: tests/test_bts_supply.js)
  const {
    intFmt, exact, units, compact, pct, fmtPct, shareBelowWhole, exchangeShare: shareOf,
    TICKET_TYPES, TICKET_RANK, ticketTypeLabel, parseTicket, nextTicketStart, statsIdFor,
    summarizeTickets, planTotalRanking, finishTotalRanking,
  } = window.SupplyMath;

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

  /** The node's page limits for the holder and ticket lists (login API get_config). */
  async function readLimits(client) {
    let cfg = null;
    try {
      cfg = await client.call(LOGIN_API, 'get_config', []);
    } catch (_) { /* older nodes do not offer it */ }
    const pick = (key, fallback) => {
      const v = cfg && cfg[key];
      return typeof v === 'number' && v > 0 ? v : fallback;
    };
    return {
      holderLimit: pick('api_limit_get_asset_holders', FALLBACK_HOLDER_LIMIT),
      ticketLimit: pick('api_limit_get_tickets', FALLBACK_TICKET_LIMIT),
    };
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
          const limits = await readLimits(client);
          return { url, client, dbApi, assetApi, holderLimit: limits.holderLimit, ticketLimit: limits.ticketLimit };
        }
        errors.push(url + ': does not allow the holder list');
        if (!fallback) {
          const limits = await readLimits(client);
          fallback = { url, client, dbApi, assetApi: null, holderLimit: 0, ticketLimit: limits.ticketLimit };
        } else client.close();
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
      holders: (holders || []).map((h) => ({
        id: String(h.account_id),
        name: String(h.name),
        amount: BigInt(String(h.amount)),
      })),
      count: Number(count),
    };
  }

  /** Every open ticket, paged by id. `complete` is false if paging stopped at MAX_TICKET_PAGES. */
  async function fetchTickets(s) {
    const pageSize = s.ticketLimit;
    const tickets = [];
    const seen = new Set();
    let start = null;
    for (let page = 0; page < MAX_TICKET_PAGES; page++) {
      const params = start == null ? [pageSize] : [pageSize, start];
      const batch = (await s.client.call(s.dbApi, 'list_tickets', params)) || [];
      let added = 0;
      for (const raw of batch) {
        const t = parseTicket(raw);
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        tickets.push(t);
        added++;
      }
      if (batch.length < pageSize) return { tickets, complete: true };
      if (added === 0) return { tickets, complete: false }; // the node ignored start_id
      start = nextTicketStart(batch[batch.length - 1].id);
    }
    return { tickets, complete: false };
  }

  // BitShares account names never change, so names found once are kept for the whole visit.
  const nameCache = new Map();

  async function resolveNames(s, ids) {
    const missing = [...new Set(ids)].filter((id) => !nameCache.has(id));
    for (let i = 0; i < missing.length; i += ACCOUNT_BATCH) {
      const objs = await s.client.call(s.dbApi, 'get_objects', [missing.slice(i, i + ACCOUNT_BATCH)]);
      for (const o of objs || []) {
        if (o && o.id && o.name) nameCache.set(String(o.id), String(o.name));
      }
    }
  }

  /**
   * Liquid BTS of accounts, from their statistics objects (statsIdFor: 2.6.N belongs to 1.2.N; its
   * core_in_balance equalled get_asset_holders' amount on 2026-12-20). Also learns the account names,
   * which the statistics object carries.
   */
  async function fetchCoreBalances(s, ids) {
    const out = new Map();
    const chunks = [];
    for (let i = 0; i < ids.length; i += ACCOUNT_BATCH) chunks.push(ids.slice(i, i + ACCOUNT_BATCH));
    await Promise.all(chunks.map(async (chunk) => {
      const objs = (await s.client.call(s.dbApi, 'get_objects', [chunk.map(statsIdFor)])) || [];
      chunk.forEach((id, k) => {
        const st = objs[k];
        if (!st || String(st.owner) !== id || st.core_in_balance == null) return; // left out: not checked
        out.set(id, BigInt(String(st.core_in_balance)));
        if (st.name) nameCache.set(id, String(st.name));
      });
    }));
    return out;
  }

  /** Top holders by total = active balance + BTS in tickets (see planTotalRanking in supply-math.js). */
  async function rankByTotal(s, rich, tix, top) {
    const plan = planTotalRanking(rich, tix, top);
    let balances = null;
    try {
      balances = await fetchCoreBalances(s, plan.toCheck.map((a) => a.id));
    } catch (_) { /* finishTotalRanking ranks the node's list alone and reports checked: false */ }
    return finishTotalRanking(plan, balances, nameCache);
  }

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

  function cell(className, text, title) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    if (title) td.title = title;
    return td;
  }

  /** Account name linked to the explorer, plus its label tag. `name` falls back to the account id. */
  function accountCell(name) {
    const td = document.createElement('td');
    const a = document.createElement('a');
    a.href = EXPLORER_ACCOUNT_URL + encodeURIComponent(name);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = name;
    td.appendChild(a);
    const lab = labelFor(name);
    if (lab) td.appendChild(labelTag(lab));
    return td;
  }

  /** Thin bar: `part` as a share of `whole` (both BigInt). */
  function barCell(part, whole, title) {
    const td = document.createElement('td');
    td.className = 'bar-cell';
    if (title) td.title = title;
    const track = document.createElement('div');
    track.className = 'bar-track';
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.width = (whole > 0n ? pct(part, whole) : 0) + '%';
    track.appendChild(bar);
    td.appendChild(track);
    return td;
  }

  const wholeUnits = (raw, p) => intFmt.format(Math.round(units(raw, p)));
  const plural = (n, one, many) => intFmt.format(n) + ' ' + (n === 1 ? one : many);

  /**
   * rows: [{ id, name, active, tickets, total }] in display order. `ranking` (from rankByTotal) is null
   * when the vote tickets couldn't be read: the table then keeps the node's active-balance order and
   * hides the Total and In tickets columns.
   */
  function renderHolders(rich, sp, requestedTop, holderLimit, ranking) {
    const body = $('rich-body');
    const p = sp.precision;
    const sym = sp.symbol;
    $('rich-msg').hidden = true;
    $('rich-table').hidden = false;
    $('rich-table').classList.toggle('no-tickets', !ranking);

    const rows = ranking
      ? ranking.rows
      : rich.holders.slice(0, requestedTop)
        .map((h) => ({ id: h.id, name: h.name, active: h.amount, tickets: null, total: h.amount }));
    const largest = rows.length ? rows[0].total : 0n;
    let running = 0n;
    let withTickets = 0;
    let rowsTicketAmount = 0n;
    const frag = document.createDocumentFragment();

    rows.forEach((r, i) => {
      running += r.total;
      const tr = document.createElement('tr');
      tr.dataset.name = r.name || nameCache.get(r.id) || r.id;
      const t = r.tickets;
      const activeTitle = exact(r.active, p) + ' ' + sym + ' active (liquid)';
      const totalTitle = exact(r.total, p) + ' ' + sym
        + (t ? ' = ' + exact(r.active, p) + ' active + ' + exact(t.amount, p) + ' in tickets' : ' (no tickets)');

      let tixCell;
      if (t) {
        withTickets++;
        rowsTicketAmount += t.amount;
        tixCell = cell('num tix', wholeUnits(t.amount, p),
          exact(t.amount, p) + ' ' + sym + ' in ' + plural(t.count, 'ticket', 'tickets')
          + ', voting weight ' + exact(t.value, p));
      } else {
        tixCell = cell('num tix none', '–', ranking ? 'No vote tickets' : '');
      }

      tr.append(
        cell('num rank', String(i + 1)),
        accountCell(r.name || nameCache.get(r.id) || r.id),
        barCell(r.total, largest, ranking ? totalTitle : activeTitle),
        cell('num tix total-col', wholeUnits(r.total, p), totalTitle),
        cell('num', wholeUnits(r.active, p), activeTitle),
        tixCell,
        cell('num', fmtPct(pct(r.total, sp.current), 2)),
        cell('num cum', fmtPct(pct(running, sp.current), 2)),
      );
      frag.appendChild(tr);
    });
    body.replaceChildren(frag);
    markMine();

    // Summary line
    const sum = [];
    if (Number.isFinite(rich.count)) sum.push(intFmt.format(rich.count) + ' accounts hold ' + sym + '.');
    if (rows.length >= 10) {
      const top10 = rows.slice(0, 10).reduce((acc, r) => acc + r.total, 0n);
      let line = 'The top 10 hold ' + fmtPct(pct(top10, sp.current), 1) + ' of circulating supply';
      if (rows.length > 10) line += ', the top ' + rows.length + ' hold ' + fmtPct(pct(running, sp.current), 1);
      sum.push(line + (ranking ? ', counting BTS in vote tickets.' : '.'));
    }
    if (ranking) {
      if (withTickets > 0) {
        sum.push(withTickets + ' of the ' + rows.length + ' ' + (withTickets === 1 ? 'has ' : 'have ')
          + compact(rowsTicketAmount, p) + ' ' + sym + ' in vote tickets.');
      }
      if (ranking.added > 0) {
        sum.push(ranking.added + (ranking.added === 1 ? ' of them is' : ' of them are') + ' outside the node’s top '
          + rich.holders.length + ' by active balance and ' + (ranking.added === 1 ? 'ranks' : 'rank')
          + ' here because of ' + (ranking.added === 1 ? 'its' : 'their') + ' tickets.');
      }
      if (!ranking.checked) {
        sum.push('Ticket holders outside the node’s top ' + rich.holders.length + ' by active balance couldn’t be'
          + ' checked, so accounts holding mostly ticket BTS may be missing.');
      }
    } else {
      sum.push('Ranked by active balance only, because the vote tickets couldn’t be read.');
    }
    if (requestedTop > holderLimit) sum.push('This node lists at most ' + holderLimit + ' holders.');
    setText('rich-sum', sum.join(' ') || ' ');
  }

  function renderNoHolders(text) {
    $('rich-body').replaceChildren();
    $('rich-table').hidden = true;
    setText('rich-sum', ' ');
    showRichMessage(text);
  }

  // ---------------------------------------------------------------------------
  // Vote tickets (chain data goes in through textContent only)
  // ---------------------------------------------------------------------------

  function renderTickets(tix, complete, sp, requestedTop) {
    const p = sp.precision;
    const sym = sp.symbol;
    const total = tix.total;
    $('tix-msg').hidden = !(!complete || total.count === 0);
    if (!complete) {
      setText('tix-msg', 'The node stopped listing tickets after ' + intFmt.format(total.count)
        + '. The totals below are missing the rest.');
    } else if (total.count === 0) {
      setText('tix-msg', 'There are no open vote tickets.');
    }

    // Tiles
    setText('tl-v', compact(total.amount, p));
    setText('tl-d', exact(total.amount, p) + ' ' + sym);
    setText('tl-p', fmtPct(pct(total.amount, sp.current), 2) + ' of circulating supply');
    setText('tw-v', compact(total.value, p));
    setText('tw-d', total.amount > 0n
      ? (Number((total.value * 100n) / total.amount) / 100).toFixed(2) + '× the locked BTS'
      : ' ');
    setText('tw-p', 'Sum of each ticket’s weight on chain');
    setText('tc-v', intFmt.format(total.count));
    setText('tc-d', 'Held by ' + plural(tix.accounts.length, 'account', 'accounts'));
    const moving = [];
    const charging = tix.byStatus.get('charging');
    const withdrawing = tix.byStatus.get('withdrawing');
    if (charging) moving.push(intFmt.format(charging.count) + ' charging');
    if (withdrawing) moving.push(intFmt.format(withdrawing.count) + ' withdrawing');
    setText('tc-p', moving.length ? moving.join(', ') : 'None charging or withdrawing');

    // By lock period: rows in lock order; "Not locked yet" and unknown types only when present
    const typeRows = [];
    for (const [key, agg] of tix.byType) {
      const def = TICKET_TYPES[TICKET_RANK.get(key)];
      if (!def && agg.count === 0) continue;
      if (key === 'liquid' && agg.count === 0) continue;
      typeRows.push([def ? def.label : key, def ? def.weight : '?', agg]);
    }
    const typeFrag = document.createDocumentFragment();
    for (const [label, weight, agg] of typeRows) {
      const tr = document.createElement('tr');
      const amtTitle = exact(agg.amount, p) + ' ' + sym;
      tr.append(
        cell('', label),
        cell('num', weight),
        cell('num', intFmt.format(agg.count)),
        barCell(agg.amount, total.amount, amtTitle),
        cell('num', wholeUnits(agg.amount, p), amtTitle),
        cell('num', fmtPct(pct(agg.amount, total.amount), 2)),
        cell('num', wholeUnits(agg.value, p), exact(agg.value, p)),
      );
      typeFrag.appendChild(tr);
    }
    const foot = document.createElement('tr');
    foot.className = 'total';
    foot.append(
      cell('', 'All tickets'),
      cell('num', ''),
      cell('num', intFmt.format(total.count)),
      cell('bar-cell', ''),
      cell('num', wholeUnits(total.amount, p), exact(total.amount, p) + ' ' + sym),
      cell('num', total.count ? '100.00%' : '–'),
      cell('num', wholeUnits(total.value, p), exact(total.value, p)),
    );
    typeFrag.appendChild(foot);
    $('tix-types-body').replaceChildren(typeFrag);
    $('tix-types').hidden = false;

    // Top ticket holders
    const rows = tix.accounts.slice(0, requestedTop);
    const largest = rows.length ? rows[0].amount : 0n;
    const frag = document.createDocumentFragment();
    rows.forEach((acct, i) => {
      const tr = document.createElement('tr');
      tr.dataset.name = nameCache.get(acct.id) || acct.id;
      const amtTitle = exact(acct.amount, p) + ' ' + sym;
      // Tooltip: the account's BTS per lock period, longest lock first
      const split = [...acct.byType]
        .sort(([a], [b]) => (TICKET_RANK.get(b) ?? -1) - (TICKET_RANK.get(a) ?? -1))
        .map(([type, amount]) => ticketTypeLabel(type) + ': ' + exact(amount, p) + ' ' + sym)
        .join(' · ');
      const moving = [];
      if (acct.charging) moving.push(acct.charging + ' charging');
      if (acct.withdrawing) moving.push(acct.withdrawing + ' withdrawing');
      tr.append(
        cell('num rank', String(i + 1)),
        accountCell(nameCache.get(acct.id) || acct.id),
        barCell(acct.amount, largest, amtTitle),
        cell('num', wholeUnits(acct.amount, p), amtTitle),
        cell('num', wholeUnits(acct.value, p), exact(acct.value, p)),
        cell('num', intFmt.format(acct.count), moving.join(', ')),
        cell('', ticketTypeLabel(acct.mainType) + (acct.byType.size > 1 ? ' +' : ''), split),
        cell('num cum', fmtPct(pct(acct.amount, total.amount), 2)),
      );
      frag.appendChild(tr);
    });
    $('tix-body').replaceChildren(frag);
    markMine();
    $('tix-table').hidden = rows.length === 0;
    $('tix-top-h').hidden = rows.length === 0;
    if (rows.length) {
      const shown = rows.reduce((acc, a) => acc + a.amount, 0n);
      setText('tix-top-sum', (rows.length === tix.accounts.length
        ? 'All ' + plural(rows.length, 'account', 'accounts') + ' with tickets are listed.'
        : 'The top ' + rows.length + ' hold ' + shareBelowWhole(shown, total.amount) + ' of all BTS in tickets.'));
    } else {
      setText('tix-top-sum', ' ');
    }
  }

  function renderNoTickets(text) {
    for (const id of ['tl', 'tw', 'tc']) {
      setText(id + '-v', '–');
      setText(id + '-d', ' ');
      setText(id + '-p', ' ');
    }
    $('tix-types-body').replaceChildren();
    $('tix-types').hidden = true;
    $('tix-body').replaceChildren();
    $('tix-table').hidden = true;
    $('tix-top-h').hidden = true;
    setText('tix-top-sum', ' ');
    setText('tix-msg', text);
    $('tix-msg').hidden = false;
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

    // Holders (asset API) and tickets (database API) are independent: fetch both at once, and let
    // either fail without hiding the other.
    const holdersTask = s.assetApi != null
      ? fetchHolders(s, Math.min(Math.max(top, EXCHANGE_SCAN), s.holderLimit))
        .then((rich) => ({ rich }))
        .catch((e) => ({ richError: 'The node refused the holder list: ' + e.message }))
      : Promise.resolve({
        richError: choice === 'auto'
          ? 'None of the nodes that answered allows the holder list right now. Try Refresh later.'
          : 'This node does not allow the holder list. Choose Automatic or another node.',
      });
    const ticketsTask = fetchTickets(s)
      .then((r) => ({ tickets: summarizeTickets(r.tickets), ticketsComplete: r.complete }))
      .catch((e) => ({ ticketError: 'Couldn\'t read the vote tickets: ' + e.message }));
    const [h, t] = await Promise.all([holdersTask, ticketsTask]);

    if (h.rich) for (const x of h.rich.holders) nameCache.set(x.id, x.name);
    const ranking = h.rich && t.tickets ? await rankByTotal(s, h.rich, t.tickets, top) : null;
    if (t.tickets) {
      try {
        await resolveNames(s, t.tickets.accounts.slice(0, top).map((a) => a.id));
      } catch (_) { /* names are optional: those rows show the account id instead */ }
    }
    return {
      url: s.url,
      holderLimit: s.holderLimit,
      supply,
      rich: h.rich || null,
      richError: h.richError || null,
      ranking,
      tickets: t.tickets || null,
      ticketsComplete: Boolean(t.ticketsComplete),
      ticketError: t.ticketError || null,
    };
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
        renderHolders(data.rich, data.supply, top, data.holderLimit, data.ranking);
        renderExchangeTile(data.rich.holders, data.supply);
      } else {
        renderNoHolders(data.richError);
        clearExchangeTile('Needs the holder list, which this node refuses');
      }
      if (data.tickets) renderTickets(data.tickets, data.ticketsComplete, data.supply, top);
      else renderNoTickets(data.ticketError);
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

  // The desktop's logged-in account, highlighted when it is in either list
  let myAccount = null;

  function markMine() {
    for (const body of [$('rich-body'), $('tix-body')]) {
      for (const tr of body.rows) {
        const mine = myAccount != null && tr.dataset.name === myAccount;
        tr.classList.toggle('is-mine', mine);
        if (mine) tr.title = 'The account logged in on the desktop'; else tr.removeAttribute('title');
      }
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
