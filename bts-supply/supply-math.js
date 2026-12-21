/*
 * BTS Supply: the pure parts (formatting, percentages, account labels, exchange share, vote ticket
 * totals and the ranking by total), kept apart from the page so a Node test can load them:
 * node tests/test_bts_supply.js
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

  /** part / whole to 2 decimals, never rounded up to "100.00%" while part is smaller than whole. */
  function shareBelowWhole(part, whole) {
    const text = fmtPct(pct(part, whole), 2);
    return part < whole && text === '100.00%' ? 'over 99.99%' : text;
  }

  // ---------------------------------------------------------------------------
  // Vote tickets (bitshares-core protocol/ticket.hpp, chain/ticket_object.hpp)
  // ---------------------------------------------------------------------------

  // Ticket types in lock order. Nodes send the name; the index is accepted too. `liquid` only shows
  // up while a new ticket is charging (weight 0). Weight = the chain's own value multiplier.
  const TICKET_TYPES = [
    { key: 'liquid', label: 'Not locked yet', weight: '0×' },
    { key: 'lock_180_days', label: '180 days', weight: '2×' },
    { key: 'lock_360_days', label: '360 days', weight: '4×' },
    { key: 'lock_720_days', label: '720 days', weight: '8×' },
    { key: 'lock_forever', label: 'Forever', weight: '8× falling to 0' },
  ];
  const TICKET_RANK = new Map(TICKET_TYPES.map((t, i) => [t.key, i]));
  const TICKET_ID_RE = /^1\.18\.(\d+)$/;
  const ACCOUNT_ID_RE = /^1\.2\.(\d+)$/;

  const byBigDesc = (a, b) => (b > a) - (b < a);
  const byAmountDesc = (a, b) => byBigDesc(a.amount, b.amount);

  function ticketTypeKey(t) {
    if (typeof t === 'number') return TICKET_TYPES[t] ? TICKET_TYPES[t].key : 'unknown';
    return String(t);
  }

  function ticketTypeLabel(key) {
    return TICKET_RANK.has(key) ? TICKET_TYPES[TICKET_RANK.get(key)].label : key;
  }

  /** A list_tickets entry as { id, account, type (current_type), status, amount, value } with BigInts. */
  function parseTicket(t) {
    return {
      id: String(t.id),
      account: String(t.account),
      type: ticketTypeKey(t.current_type),
      status: String(t.status),
      amount: BigInt(String(t.amount.amount)),
      value: BigInt(String(t.value)),
    };
  }

  /** list_tickets start_id for the page after the one ending at `lastId` ("1.18.557" → "1.18.558"). */
  function nextTicketStart(lastId) {
    const m = TICKET_ID_RE.exec(String(lastId));
    if (!m) throw new Error('unexpected ticket id ' + lastId);
    return '1.18.' + (Number(m[1]) + 1);
  }

  /** The statistics object of account 1.2.N is 2.6.N; its core_in_balance is the account's BTS. */
  function statsIdFor(accountId) {
    const m = ACCOUNT_ID_RE.exec(String(accountId));
    if (!m) throw new Error('unexpected account id ' + accountId);
    return '2.6.' + m[1];
  }

  /**
   * The lock type holding most of an account's ticket BTS (ties go to the longer lock). Many accounts
   * pair a large 720-day ticket with a token 1 BTS forever ticket, so "longest lock" would mislead.
   */
  function mainLockType(amountsByType) {
    let best = null;
    let bestAmount = -1n;
    for (const [type, amount] of amountsByType) {
      const rank = TICKET_RANK.has(type) ? TICKET_RANK.get(type) : -1;
      const bestRank = best != null && TICKET_RANK.has(best) ? TICKET_RANK.get(best) : -1;
      if (amount > bestAmount || (amount === bestAmount && rank > bestRank)) {
        best = type;
        bestAmount = amount;
      }
    }
    return best;
  }

  /** Totals overall, by current lock type, by status and by account (largest first). */
  function summarizeTickets(tickets) {
    const empty = () => ({ count: 0, amount: 0n, value: 0n });
    const add = (acc, t) => { acc.count++; acc.amount += t.amount; acc.value += t.value; };
    const total = empty();
    const byType = new Map(TICKET_TYPES.map((t) => [t.key, empty()]));
    const byStatus = new Map();
    const byAccount = new Map();
    for (const t of tickets) {
      add(total, t);
      if (!byType.has(t.type)) byType.set(t.type, empty());
      add(byType.get(t.type), t);
      if (!byStatus.has(t.status)) byStatus.set(t.status, empty());
      add(byStatus.get(t.status), t);
      let acct = byAccount.get(t.account);
      if (!acct) {
        acct = Object.assign(empty(), { id: t.account, byType: new Map(), charging: 0, withdrawing: 0 });
        byAccount.set(t.account, acct);
      }
      add(acct, t);
      acct.byType.set(t.type, (acct.byType.get(t.type) || 0n) + t.amount);
      if (t.status === 'charging') acct.charging++;
      if (t.status === 'withdrawing') acct.withdrawing++;
    }
    for (const acct of byAccount.values()) acct.mainType = mainLockType(acct.byType);
    const accounts = [...byAccount.values()].sort(byAmountDesc);
    return { total, byType, byStatus, byAccount, accounts };
  }

  // ---------------------------------------------------------------------------
  // Top holders ranked by total = active balance + BTS in vote tickets
  // ---------------------------------------------------------------------------

  /**
   * Step 1 of ranking by total. `rich` is the node's holder list ({ holders: [{ id, name, amount }],
   * count }), which is sorted by active balance only; `tix` is summarizeTickets(...).
   *
   * Every account outside the list has an active balance of at most the last listed one (`floor`). So a
   * ticket holder outside the list can only reach the top n if floor + its tickets is at least the n-th
   * largest listed total (`cutoff`): those are returned in `toCheck`, to be looked up. Accounts outside
   * the list with no tickets have total <= floor <= cutoff and can't get in, so ranking is exact for n up
   * to the length of the node's list.
   */
  function planTotalRanking(rich, tix, top) {
    const n = Math.min(top, rich.holders.length);
    const rows = new Map();
    if (n === 0) return { n, rows, toCheck: [] };
    for (const h of rich.holders) {
      const tickets = tix.byAccount.get(h.id) || null;
      rows.set(h.id, { id: h.id, name: h.name, active: h.amount, tickets,
        total: h.amount + (tickets ? tickets.amount : 0n), listed: true });
    }
    const listedAll = Number.isFinite(rich.count) && rich.count <= rich.holders.length;
    const floor = listedAll ? 0n : rich.holders[rich.holders.length - 1].amount;
    const cutoff = [...rows.values()].map((r) => r.total).sort(byBigDesc)[n - 1];
    const toCheck = tix.accounts.filter((a) => !rows.has(a.id) && floor + a.amount >= cutoff);
    return { n, rows, toCheck };
  }

  /**
   * Step 2: add the checked accounts with their real active balances (`balances`: Map id → BigInt, or
   * null if the lookup failed) and rank. `checked` is false when any of them could not be looked up:
   * the ranking may then miss accounts that hold mostly ticket BTS.
   */
  function finishTotalRanking(plan, balances, names) {
    const rows = new Map(plan.rows);
    let checked = balances != null;
    for (const a of plan.toCheck) {
      const active = balances ? balances.get(a.id) : undefined;
      if (active == null) { checked = false; continue; }
      rows.set(a.id, { id: a.id, name: (names && names.get(a.id)) || null, active, tickets: a,
        total: active + a.amount, listed: false });
    }
    const ranked = [...rows.values()].sort((a, b) =>
      byBigDesc(a.total, b.total) || byBigDesc(a.active, b.active) || (a.id < b.id ? -1 : 1));
    const shown = ranked.slice(0, plan.n);
    return { rows: shown, checked, added: shown.filter((r) => !r.listed).length, looked: plan.toCheck.length };
  }

  return {
    intFmt, exact, units, compact, pct, fmtPct, shareBelowWhole, makeLabeler, exchangeShare, HINT_NOTE,
    TICKET_TYPES, TICKET_RANK, ticketTypeKey, ticketTypeLabel, parseTicket, nextTicketStart, statsIdFor,
    mainLockType, summarizeTickets, planTotalRanking, finishTotalRanking,
  };
});
