// Gilded Compass page (everything the site does in the browser). Loaded as a file, not inline, so the Content-Security-Policy
// can allow only scripts from this site. aggregate.js (GCAgg) is loaded just before it.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Math.round(n || 0).toLocaleString('en-US');
  const money = n => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'b' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'm' : n >= 1e4 ? '$' + (n / 1e3).toFixed(1) + 'k' : '$' + fmt(n);
  const ONE = '$1 items';
  const PAGE = 100;
  const REGULARS = 15; // "your regulars": pinned sellers first, then your most-bought-from, 15 in all
  // Bazaars are checked from this page only: your regulars and the cards shown when it opens, cards newly shown (Show more,
  // filters, search) when they appear, and again on Check now. No timers (your key's calls are limited), and a seller any
  // player checked in the last few minutes is not checked again: that answer is used.
  const RECENT = 300, RECENT_NOW = 30; // "checked recently" in seconds: when the page opens / shows more, and for Check now
  // (Torn itself answers from a cache for about 30 seconds, so checking sooner than that would only repeat the same answer)

  // One small icon per Torn item type.
  const ICON = {
    'Plushie': '🧸', 'Flower': '🌸', 'Drug': '💊', 'Booster': '⚡', 'Candy': '🍬', 'Alcohol': '🍺', 'Energy Drink': '🥤',
    'Medical': '🩹', 'Weapon': '⚔️', 'Melee': '🗡️', 'Primary': '🔫', 'Secondary': '🔫', 'Temporary': '💣', 'Armor': '🛡️', 'Defensive': '🛡️',
    'Material': '🪵', 'Tool': '🔧', 'Clothing': '👕', 'Jewelry': '💍', 'Special': '✨', 'Supply Pack': '📦', 'Car': '🚗',
    'Enhancer': '⚙️', 'Collectible': '🏆', 'Artifact': '🏺', 'Book': '📖', 'Other': '🔹', 'Unused': '▫️', 'Unknown': '❔', [ONE]: '🪙'
  };
  const icon = t => ICON[t] || '🔸';

  // Browser storage: only conveniences for this viewer (visits, notes, settings). Always wrapped.
  const ls = {
    get(k, d) { try { const v = localStorage.getItem('gc_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('gc_' + k, JSON.stringify(v)); } catch (e) { /* storage off */ } }
  };
  let visits = ls.get('visits', {});      // id -> ms of last click
  let notes = ls.get('notes', {});        // id -> text
  let resetAt = ls.get('resetAt', 0);     // glow older than this is off (history kept)
  let span = ls.get('span', 3600);

  const EMPTY = { sellers: [], purchases: 0, first: 0, last: 0, lastUpload: 0 };
  let RAW = [], ITEMS = {}, SETTINGS = { lookback: 60 }, ME = null, PREMIUM = null; // as sent by the site; the list is worked out from these
  let tourAt = -1; // the welcome tour's step on screen (-1 = not shown)
  let LAST = 0; // the last purchase bundle this page has, so later fetches bring only new ones
  let KEEPS = new Map(); // id -> { pin, note }: pinned sellers and ones with a note (as the site knows it) stay on your list for good
  const pinned = id => !!(KEEPS.get(id) || {}).pin;
  const removed = id => !!(KEEPS.get(id) || {}).hide; // you took this seller off your list
  let removedNames = ls.get('removedNames', {}); // id -> name when removed (the site may forget the name later)
  const setKeeps = rows => { const old = KEEPS; KEEPS = new Map(rows.map(([id, p, n, h, nm]) => [id, { pin: p, note: n, hide: h || 0, name: nm || (old.get(id) || {}).name || null }])); };
  let SEEN = new Set(), TOPS = []; // purchase log ids already here (a purchase sent twice counts once); your top 100 as the site knows it
  let DATA = EMPTY;
  const STATUS = new Map(); // id -> { o, b, m, t, name, nt }
  let since = 0, skew = 0, lastUpload = 0, offline = false, siteErr = null; // siteErr: the site answered with an error
  // The filters you used last on this device (item types, Open/Closed, Visited) come back when the page opens again; the sort
  // box is remembered too. The search box starts empty.
  const savedF = (() => {
    const f = ls.get('filters', null) || {};
    return { chips: Array.isArray(f.chips) ? f.chips.filter(c => typeof c === 'string' && c && c.length <= 60).slice(0, 40) : [],
      items: Array.isArray(f.items) ? f.items.map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 1e7).slice(0, 20) : [],
      baz: ['any', 'open', 'closed'].includes(f.baz) ? f.baz : 'any', visit: ['any', 'yes', 'no'].includes(f.visit) ? f.visit : 'any' };
  })();
  const st = { q: '', chips: new Set(savedF.chips), items: new Set(savedF.items), baz: savedF.baz, visit: savedF.visit, sort: ls.get('sort', 'rank'), shown: PAGE }; // chips: item types picked (none = everything)
  const saveFilters = () => ls.set('filters', { chips: [...st.chips], items: [...st.items], baz: st.baz, visit: st.visit });
  let INRANGE = [], PICKED = null; // purchases inside the 60 days; totals for the picked item types ({ key, by })
  // Totals per seller for the picked item types (worked out again only when the pick or the data changes).
  function picked() {
    const key = [...st.chips].sort().join('|') + '#' + [...st.items].sort().join(',');
    if (!PICKED || PICKED.key !== key) {
      const per = new Map(); // seller -> Map(item -> how many), for the picked items only
      if (st.items.size) for (const p of INRANGE) for (const [it, q] of p[2] || []) {
        if (!st.items.has(Number(it))) continue;
        const m = per.get(Number(p[1])) || new Map(); m.set(Number(it), (m.get(Number(it)) || 0) + Number(q)); per.set(Number(p[1]), m);
      }
      PICKED = { key, by: GCAgg.forTypes(INRANGE, ITEMS, st.chips, st.items), per };
    }
    return PICKED.by;
  }
  const filtering = () => st.chips.size > 0 || st.items.size > 0; // item types or items picked
  const itemName = id => (ITEMS[id] && ITEMS[id][0]) || 'Item #' + id;
  const itemType = id => (ITEMS[id] && ITEMS[id][1]) || 'Unknown';
  const itemsFor = id => { picked(); const m = PICKED.per.get(id); return m ? [...m].sort((a, b) => b[1] - a[1]).slice(0, 3) : []; };
  const chipLabel = () => [...st.chips].concat([...st.items].map(itemName)).join(' + ');
  let list = [], hiddenNoBazaar = 0;
  let token = ls.get('token', null), started = false;
  let busyUntil = 0, renderTimer = null;

  const serverNow = () => Date.now() / 1000 + skew;
  const ago = sec => (sec ? since_(serverNow() - sec) : '');
  const agoMs = ms => since_((Date.now() - ms) / 1000); // visit times use this browser's clock
  function since_(diff) {
    const s = Math.max(0, Math.round(diff));
    return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago';
  }

  function nameOf(id) { const s = STATUS.get(id); return s && s.name ? s.name : null; }
  // The newest thing known about a seller's bazaar, with when it was seen (ms): your 🧭 userscript's own check (Check now, the
  // regulars checks) or the last change the site heard of (any player's check). Within 30 s they count as the same moment.
  const FRESH = new Map(); // id -> { at (ms), o, b, m }
  function latest(id) {
    const f = FRESH.get(id), s = STATUS.get(id), st = s && s.t ? (s.t - skew) * 1000 : 0;
    if (f && f.at >= st - 30000) return f;
    return s && s.t ? { at: st, o: s.o, b: s.b, m: s.m } : null;
  }
  function baz(id) {
    const l = latest(id);
    if (!l) return 'unchecked';
    if (l.m === 2) return 'private'; // Torn keeps this player's bazaar private (error 7): can't say open or closed
    if (l.m || !l.b) return 'none'; // no bazaar (or account gone): never on the site, even if Torn also says "open"
    return l.o ? 'open' : 'closed';
  }
  const SEAL = { open: 'Open', closed: 'Closed', unchecked: 'Checking', private: 'Private' };
  function seal(id) {
    const b = baz(id), l = latest(id), f = FRESH.get(id);
    const tip = b === 'private' ? 'Torn keeps this player\'s bazaar private, so no key can see whether it is open. Tap the name to look on Torn.'
      : f && l === f ? 'Checked ' + agoMs(f.at) + ' from this page. Press Check now for a fresh look.'
      : l ? 'Last change seen ' + agoMs(l.at) + '. A card is checked when it is shown on this page, and again when you press Check now.'
      : 'Not checked yet: it is checked shortly (or press Check now)';
    return `<span class="seal ${b}" title="${esc(tip)}"><i></i>${SEAL[b] || ''}</span>`;
  }
  function visitedAt(id) { return visits[id] || 0; }
  // Visited "recently": within the glow time chosen in ⚙ and since Reset glow. The card glows and the Visited / Not visited
  // filters count it as visited (a visit before that only shows on the card's "✓ visited" line, on a computer).
  function glowing(id) { const v = visitedAt(id); return v > resetAt && Date.now() - v < span * 1000; }
  const spanText = () => ({ 1800: '30 minutes', 3600: 'hour', 14400: '4 hours', 86400: 'day' })[span] || Math.round(span / 60) + ' minutes';
  const profile = id => 'https://www.torn.com/profiles.php?XID=' + id;
  const bazaar = id => 'https://www.torn.com/bazaar.php?userId=' + id + '#/'; // the id goes before the # (Torn ignores it after #); #/ on the end

  /* ---------- building the list ---------- */
  function compute() {
    const q = st.q.trim().toLowerCase();
    let out = [];
    hiddenNoBazaar = 0;
    const pickedBy = filtering() ? picked() : null;
    for (const s of DATA.sellers) {
      if (baz(s.id) === 'none') { hiddenNoBazaar++; continue; } // no bazaar (or account gone): never on the site
      const v = pickedBy ? pickedBy.get(s.id) : s.tot; // any of the picked item types or items
      if (v) out.push({ s, v });
    }
    // with items picked: where you bought the most of them; otherwise most purchases first
    out.sort(st.items.size ? (a, b) => b.v[1] - a.v[1] || b.v[0] - a.v[0] || a.s.id - b.s.id : (a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || a.s.id - b.s.id);
    out.forEach((x, i) => { x.rank = i + 1; });
    out = out.filter(x => {
      const id = x.s.id;
      if (q) {
        const hay = (nameOf(id) || '') + ' ' + id + ' ' + (notes[id] || '');
        if (!hay.toLowerCase().includes(q) && !boughtItemNamed(id, q)) return false; // (or an item you bought from them)
      }
      const b = baz(id);
      if (st.baz === 'open' && b !== 'open') return false;
      if (st.baz === 'closed' && b !== 'closed') return false;
      if (st.visit === 'yes' && !glowing(id)) return false;
      if (st.visit === 'no' && glowing(id)) return false;
      return true;
    });
    const ORDER = { open: 0, closed: 1, unchecked: 2 };
    const by = {
      rank: (a, b) => a.rank - b.rank,
      i: (a, b) => b.v[1] - a.v[1] || a.rank - b.rank,
      s: (a, b) => b.v[2] - a.v[2] || a.rank - b.rank,
      open: (a, b) => ORDER[baz(a.s.id)] - ORDER[baz(b.s.id)] || a.rank - b.rank,
      visit: (a, b) => visitedAt(b.s.id) - visitedAt(a.s.id) || a.rank - b.rank,
      name: (a, b) => (nameOf(a.s.id) || '￿' + a.s.id).localeCompare(nameOf(b.s.id) || '￿' + b.s.id) || a.rank - b.rank
    }[st.sort] || ((a, b) => a.rank - b.rank);
    return out.sort((a, b) => pinned(b.s.id) - pinned(a.s.id) || by(a, b)); // pinned sellers first, whatever the sort
  }
  function topTypes(s, n) {
    return Object.entries(s.t).filter(e => e[0] !== ONE).sort((a, b) => b[1][1] - a[1][1]).slice(0, n);
  }
  function cardHtml(x, maxP) {
    const id = x.s.id, nm = nameOf(id), note = notes[id], v = visitedAt(id), pin = pinned(id), none = !x.v[0];
    const types = st.items.size
      ? itemsFor(id).map(([it, q]) => `<span title="${esc(itemName(it))}"><span class="ic">${icon(itemType(it))}</span><b>${fmt(q)}</b>&nbsp;${esc(itemName(it))}</span>`).join('')
      : topTypes(x.s, 3).map(([t, c]) => `<span title="${esc(t)}"><span class="ic">${icon(t)}</span><b>${fmt(c[1])}</b></span>`).join('');
    const ones = x.s.t[ONE] && !filtering() ? `<span title="$1 items"><span class="ic">${icon(ONE)}</span><b>${fmt(x.s.t[ONE][1])}</b></span>` : '';
    const why = pin && (note || (KEEPS.get(id) || {}).note) ? 'it is pinned and has a note' : pin ? 'it is pinned' : 'it has a note';
    return `<article class="cardx${glowing(id) ? ' hl' : ''}${pin ? ' pinned' : ''}" data-id="${id}">
      <div class="ct">
        <div class="ctl"><span class="rank" title="Rank by ${st.items.size ? 'how many you bought' : 'purchases'}${filtering() ? ' (' + esc(chipLabel()) + ')' : ''}">${none ? '–' : x.rank}</span>${pin ? '<span class="pinmark" title="Pinned: always on your list">📌</span>' : ''}
        <div class="whois"><a class="sl nm${nm ? '' : ' unk'}" href="${bazaar(id)}" target="_blank" rel="noopener noreferrer" title="${nm ? esc(nm) + ': open their bazaar' : 'Open their bazaar'}">${nm ? esc(nm) : 'Player ' + id}</a><a class="sl sid" href="${profile(id)}" target="_blank" rel="noopener noreferrer" title="Open their profile">[${id}]</a></div></div>
        <div class="ctm"><button class="rmbtn" data-rm="${id}" title="Remove from your list" aria-label="Remove ${esc(nm || 'player ' + id)} from your list"><i></i></button></div>
        <div class="ctr">${seal(id)}</div>
      </div>
      ${none ? `<div class="icons"><span class="kept">No buys in the last ${LOOKBACK_LABEL[SETTINGS.lookback] || SETTINGS.lookback + ' days'}. Kept on your list because ${why}.</span></div>` : `<div class="icons">${types}${ones}</div>
      <div class="stats"><span><b>${fmt(x.v[0])}</b>buys</span><span><b>${fmt(x.v[1])}</b>items</span><span class="spent" title="$${fmt(x.v[2])}"><b>${money(x.v[2])}</b></span></div>
      <div class="meter"><i style="width:${maxP ? Math.max(3, Math.round(100 * x.v[0] / maxP)) : 0}%"></i></div>`}
      <div class="cf"><span class="visit">${v ? '✓ visited ' + agoMs(v) : ''}</span><span class="cfb"><button class="pinbtn" data-pin="${id}" aria-pressed="${pin}" title="${pin ? 'Unpin' : 'Pin: show first, and keep on your list for good'}">${pin ? '📌 Pinned' : '📌 Pin'}</button><button class="notebtn" data-note="${id}">${note ? '✎ edit note' : '✎ add note'}</button></span></div>
      ${note ? `<div class="note">${esc(note)}</div>` : ''}
    </article>`;
  }

  /* ---------- rendering ---------- */
  function render() {
    renderTimer = null;
    list = compute();
    const shown = list.slice(0, st.shown);
    const maxP = list.reduce((m, x) => Math.max(m, x.v[0]), 0);
    $('rows').innerHTML = shown.map(x => cardHtml(x, maxP)).join('');
    $('empty').hidden = !!shown.length;
    $('empty').innerHTML = !DATA.sellers.length
      ? 'No purchases here yet. If you just set up the <b>🧭 Gilded Compass</b> userscript, they are on their way: this page fills in by itself as they arrive. If not, install the userscript and open Torn.'
      : emptyWhy();
    $('moreBtn').hidden = list.length <= st.shown;
    $('moreBtn').textContent = `Show ${Math.min(PAGE, list.length - st.shown)} more`;
    $('showing').textContent = list.length ? `${fmt(shown.length)} of ${fmt(list.length)} sellers` : '';
    renderStrip(); renderBearings(); renderChips(); renderItems(); renderFilterCount(); renderStatus();
    if (runOpen) renderRun(); // (the run box counts what's shown)
    checkShownSoon(); // cards shown for the first time (Show more, filters, search) get checked
  }
  // Why nothing matches: filters combine (Open + Not visited = open and not visited), and a seller not checked yet is neither
  // open nor closed. Says so, and offers to clear the filters.
  function emptyWhy() {
    const picked = [...st.chips].concat([...st.items].map(itemName), st.baz !== 'any' ? [st.baz === 'open' ? 'Open' : 'Closed'] : [], st.visit !== 'any' ? [st.visit === 'yes' ? 'Visited' : 'Not visited'] : []);
    const unchecked = st.baz !== 'any' ? DATA.sellers.filter(s => baz(s.id) === 'unchecked').length : 0;
    let t = picked.length ? `No sellers match ${esc(picked.join(' + '))}` + (picked.length > 1 ? ' together' : '') : 'No sellers match this search';
    if (unchecked) t += `: ${fmt(unchecked)} of your sellers haven't been checked yet, so they can't count as ${st.baz} yet. Press Check now`;
    else if (st.visit === 'yes') t += `. "Visited" lists the sellers you opened from this list on this device in the last ${spanText()} (change it in ⚙)`;
    return t + '.' + (picked.length ? ' <button class="btn small" data-clearall>Clear all filters</button>' : '');
  }
  // Re-render, but never while a click is in progress (replacing cards under a click can cancel it).
  function renderSoon() {
    if (renderTimer) return;
    const wait = Math.max(0, busyUntil - Date.now());
    renderTimer = setTimeout(() => { if (Date.now() < busyUntil) { renderTimer = null; renderSoon(); } else render(); }, wait);
  }
  // Your regulars: pinned sellers first, then your most-bought-from, 15 in all (sellers with a bazaar only).
  function regulars() {
    const shown = DATA.sellers.filter(s => baz(s.id) !== 'none');
    return shown.filter(s => pinned(s.id)).concat(shown.filter(s => !pinned(s.id))).slice(0, REGULARS);
  }
  // Open now = the newest answer is "open" and it comes from a check made from this page (or newer news from the site).
  // Older userscripts (before 0.5.6): the site's last answer.
  const usAll = () => verAtLeast(usVersion(), '0.5.6');
  const openNow = id => baz(id) === 'open' && (!usAll() || FRESH.has(id));
  function renderStrip() {
    const regs = regulars();
    const open = regs.filter(s => openNow(s.id));
    const waiting = regs.some(s => baz(s.id) === 'unchecked') || (usAll() && CHK.running && regs.some(s => !FRESH.has(s.id)));
    const ats = regs.map(s => (FRESH.get(s.id) || {}).at).filter(Boolean), oldest = ats.length ? Math.min(...ats) : 0;
    $('regNote').textContent = 'your ' + (regs.length || '') + ' regulars' + (usAll() && oldest ? ' · checked ' + agoMs(oldest) : '');
    $('strip').innerHTML = open.length
      ? open.map(s => `<a class="reg sl${glowing(s.id) ? ' hl' : ''}" data-id="${s.id}" href="${bazaar(s.id)}" target="_blank" rel="noopener noreferrer" title="Open their bazaar">
          <span class="seal open"><i></i></span><span class="rn">${pinned(s.id) ? '📌 ' : ''}${esc(nameOf(s.id) || 'Player ' + s.id)}</span>
          <span class="ri">${topTypes(s, 2).map(([t]) => icon(t)).join('')}</span></a>`).join('')
      : `<span class="strip-empty">${!regs.length ? 'Your regulars appear here once purchases are synced.' : waiting ? 'Checking your regulars…' : 'None of your regulars were open at the last check. Press Check now for a fresh look.'}</span>`;
  }
  // Ask your userscript (0.5.6+) to check these sellers: `fast` of them as fast as your key allows, the rest slowly, skipping
  // any a player checked in the last `within` seconds (0.5.7+). Batches come back one by one (gc:checkpart) and show at once.
  const CHK = { running: false, done: 0, total: 0, changed: 0, shared: 0, error: null, by: '' };
  const CHECKED = new Set(); // sellers already asked for during this visit (a shown card is checked once; Check now again)
  function requestChecks(ids, opt) {
    ids = [...new Set(ids)].filter(Boolean);
    if (!ids.length || !usAll()) return false;
    ids.forEach(id => CHECKED.add(id));
    if (!CHK.running) Object.assign(CHK, { running: true, done: 0, total: 0, changed: 0, shared: 0, error: null, by: '' });
    if (opt.by !== undefined) CHK.by = opt.by;
    if (!CHK.total && !opt.later) CHK.total = ids.length; // after that the userscript says the total (each seller once)
    const de = document.documentElement;
    de.setAttribute('data-gc-checkall', JSON.stringify({ ids, fast: opt.fast || 0, within: opt.within || 0, later: !!opt.later }));
    document.dispatchEvent(new Event('gc:checkall'));
    if (!opt.later) showCheck();
    return true;
  }
  const shownIds = () => list.slice(0, st.shown).map(x => x.s.id);
  // When the page opens: your regulars and the cards shown. Then, quietly, up to 30 sellers hidden for having no bazaar that
  // nobody checked in the last day (they stay hidden unless a check finds a bazaar; a wrong "no bazaar" heals by itself).
  function checkOnOpen() {
    const ids = [...new Set(regulars().map(s => s.id).concat(shownIds()))];
    requestChecks(ids, { fast: ids.length, within: RECENT });
    if (verAtLeast(usVersion(), '0.5.10')) {
      const hidden = DATA.sellers.filter(s => baz(s.id) === 'none').map(s => s.id).slice(0, 30);
      requestChecks(hidden, { within: 86400, later: true });
    }
  }
  // Cards that appear later (Show more, a filter, a search): checked once, shortly after they show.
  let shownT = null;
  function checkShownSoon() {
    clearTimeout(shownT);
    shownT = setTimeout(() => {
      if (!autoChecked || !token) return;
      const ids = shownIds().filter(id => !CHECKED.has(id));
      if (ids.length) requestChecks(ids, { fast: ids.length, within: RECENT });
    }, 700);
  }
  document.addEventListener('gc:checkpart', () => {
    let p = {}; try { p = JSON.parse(document.documentElement.getAttribute('data-gc-check-part') || '{}'); } catch (e) { return; }
    takeResults(p);
    if (p.partial) { // answers straight from Torn while a batch is still going (0.5.13+): just show them
      if (!CHK.running) return; // (a late one after the check ended)
      Object.assign(CHK, { done: Math.max(CHK.done, p.done || 0), total: Math.max(CHK.total, p.total || 0, p.done || 0) });
      showCheck(); renderStrip();
      return;
    }
    Object.assign(CHK, { done: p.done || 0, total: Math.max(p.total || 0, p.done || 0), changed: p.changed || 0, shared: p.shared || 0, running: !p.finished,
      error: p.error || null, waiting: !!p.waiting, other: !!p.other }); // all only about this moment: they go as soon as it moves on
    showCheck(); renderStrip();
    poll(); // names found for new sellers, and anything else the site has now
  });
  // Progress next to Check now: "Checking bazaars… 40 of 300", then "Checked 300 bazaars (12 changed)".
  let chkT = null;
  function showCheck() {
    const msg = $('checkMsg'); clearTimeout(chkT);
    if (CHK.running) {
      msg.textContent = `Checking bazaars… ${fmt(CHK.done)} of ${fmt(CHK.total)}`
        + (CHK.waiting ? " · Torn's limit for your key was reached (it's shared with Torn PDA and your other scripts): waiting a minute, then carrying on" : '')
        + (CHK.other ? ' · your other device (or tab) with this list open is checking: using its results, so your key isn\'t used twice' : '')
        + (CHK.error ? ' · ' + CHK.error : '');
      return;
    }
    const extra = [CHK.shared ? `${fmt(CHK.shared)} already checked recently` : '', CHK.changed ? `${fmt(CHK.changed)} changed` : ''].filter(Boolean).join(', ');
    msg.textContent = (CHK.by ? CHK.by + ' · ' : '') + `Checked ${fmt(CHK.done)} bazaar${CHK.done === 1 ? '' : 's'}` + (extra ? ` (${extra})` : '') + (CHK.error ? ' · ' + CHK.error : '');
    CHK.by = '';
    chkT = setTimeout(() => { if (!CHK.running) msg.textContent = ''; }, 12000);
  }
  // What a check by your userscript saw: used straight away (the site only stores changes, the poll brings them a bit later).
  function takeResults(r) {
    if (!r || !Array.isArray(r.results) || !r.results.length) return false;
    const now = Date.now(), ids = [];
    for (const [id, o, b, m, ck] of r.results) { FRESH.set(Number(id), { at: ck ? Math.min(now, (ck - skew) * 1000) : now, o, b, m }); ids.push(Number(id)); }
    patchCards(ids);
    return true;
  }
  function renderBearings() {
    let p = 0, i = 0, s = 0, open = 0;
    for (const x of list) { p += x.v[0]; i += x.v[1]; s += x.v[2]; if (baz(x.s.id) === 'open') open++; }
    $('bearings').innerHTML = [[fmt(list.length), 'sellers'], [fmt(open), 'open now', 1], [fmt(p), 'purchases'], [fmt(i), 'items'], [money(s), 'spent', 1]]
      .map(([v, k, g]) => `<span${g ? ' class="g"' : ''}><b>${v}</b>${k}</span>`).join('');
  }
  function renderChips() {
    const tt = {}; // items per type, counting only sellers that are shown (have a bazaar)
    for (const sl of DATA.sellers) { if (baz(sl.id) === 'none') continue; for (const k in sl.t) tt[k] = (tt[k] || 0) + sl.t[k][1]; }
    for (const c of st.chips) if (!(c in tt)) tt[c] = 0; // a picked type with nothing in it now stays visible, so it can be turned off
    const types = Object.keys(tt).filter(t => t !== ONE).sort((a, b) => tt[b] - tt[a]);
    if (ONE in tt) types.push(ONE);
    const chip = (val, label, ic, n) => `<button class="chip" data-chip="${esc(val)}" aria-pressed="${val ? st.chips.has(val) : !st.chips.size}"><span class="ic">${ic}</span>${esc(label)}${n != null ? `<b>${fmt(n)}</b>` : ''}</button>`;
    $('chips').innerHTML = chip('', 'Everything', '🧭', null) + types.map(t => chip(t, t, icon(t), tt[t])).join('');
  }
  function renderFilterCount() {
    const n = st.chips.size + st.items.size + (st.baz !== 'any' ? 1 : 0) + (st.visit !== 'any' ? 1 : 0);
    $('filtersBtn').textContent = n ? `Filters (${n})` : 'Filters';
    $('clearFilters').hidden = !n;
  }
  function renderStatus() {
    const ids = DATA.sellers.map(s => s.id).filter(id => baz(id) !== 'none');
    let checked = 0;
    for (const id of ids) { const s = STATUS.get(id); if (s && s.t) checked++; }
    const ckAt = checkedAt(), keyErr = usAttr('data-gc-keyerr'), old = hasUserscript() && !usCanCheck();
    $('statusline').classList.toggle('stale', offline || !!siteErr || !!keyErr || old);
    $('statustext').textContent = siteErr ? 'Not available right now, retrying…' : offline ? 'Offline, retrying…'
      : `Live · ${fmt(checked)} of ${fmt(ids.length)} checked` + (ckAt ? ` · your 🧭 checked ${agoMs(ckAt)}` : '');
    const n = [];
    if (siteErr) n.push(siteErr);
    if (keyErr) n.push(keyErr);
    if (old) n.push(`Your 🧭 userscript (version ${usVersion()}) is too old to check bazaars. Update it from Greasy Fork (Tampermonkey: Dashboard › "Check for userscript updates"; Torn PDA updates it on its own).`);
    $('notices').innerHTML = n.map(t => `<div class="notice">${esc(t)}</div>`).join('') + premNotice();
    $('footer').textContent = (lastUpload ? `Purchases last synced ${ago(lastUpload)} by the 🧭 userscript` : 'No purchases synced yet')
      + (removedCount() ? ` · ${fmt(removedCount())} removed (⚙ Settings to restore)` : '');
  }
  // ---------- ⭐ Premium: a free 2-week trial for everyone, then a Xanax sent to the site owner in Torn adds days ----------
  const premNow = () => Date.now() / 1000 + skew;
  const premOn = () => !!(PREMIUM && PREMIUM.until > premNow());
  const premTrial = () => premOn() && PREMIUM.trialEnds && PREMIUM.until <= PREMIUM.trialEnds + 60; // (only the free trial so far)
  const premLeft = () => Math.max(0, Math.ceil((PREMIUM.until - premNow()) / 86400));
  const premForever = () => !!(PREMIUM && PREMIUM.forever && premOn()); // the site owner: premium for good
  const daysText = n => `${n} day${n === 1 ? '' : 's'}`;
  const ownerText = () => PREMIUM ? `<b>${esc(PREMIUM.ownerName || 'the site owner')}</b> [${Number(PREMIUM.ownerId) || ''}]` : 'the site owner';
  function premBadge() {
    if (!PREMIUM) return '';
    if (premForever()) return '<span class="prembadge" title="Premium for good: you are the site owner">⭐ Premium · always</span>';
    return premOn() ? `<span class="prembadge" title="${premTrial() ? 'Free trial' : 'Premium'} until ${esc(new Date(PREMIUM.until * 1000).toLocaleDateString())}">⭐ ${premTrial() ? 'Trial' : 'Premium'} · ${daysText(premLeft())}</span>` : '';
  }
  function renderPremium() {
    const box = $('svPremium'); if (!box || !PREMIUM) return;
    const until = new Date(PREMIUM.until * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const status = premForever() ? '⭐ Premium · always on (you are the site owner)' : premOn() ? `⭐ ${premTrial() ? 'Free trial' : 'Premium'} · ${daysText(premLeft())} left (until ${esc(until)})`
      : PREMIUM.until ? `No premium (it ended ${esc(until)})` : 'No premium';
    box.innerHTML = `<h3>⭐ Premium</h3><p class="premst">${status}</p>
      <p><b>What you get with premium:</b></p>
      <ul class="premlist">
        <li><b>${PREMIUM.days ? Math.round(PREMIUM.days / 30) : 3} months of purchase history</b> instead of ${PREMIUM.freeDays || 60} days. Your 🧭 userscript fills in the older purchases on its next sync.</li>
        <li><b>Bazaar runs</b> (▶ Run, next to Check now): go through your sellers one after another. A bar on Torn takes you to the next open bazaar with one tap, skipping closed ones, with ◀ back, Skip, the whole run list, your notes and quick pin, and a heads-up when a seller opens; run your whole list or just what your filters show, and save the runs you do often. Runs are premium only.</li>
      </ul>
      <p><b>Free for everyone:</b> your list of sellers, open/closed checks, filters, item search, pins and notes.</p>
      ${premForever() ? `<p><b>How players get it:</b> they send <b>1 Xanax</b> to you in Torn with the message <b>Gilded Compass</b>; each adds <b>${daysText(PREMIUM.daysPerXanax || 14)}</b>. Your 🧭 userscript credits it the next time you are on Torn.</p>` : `<p><b>To get it or add to it:</b> in Torn, send <b>1 Xanax</b> to ${ownerText()} with the message <b>Gilded Compass</b> (Items › Xanax › Send, and type Gilded Compass in the message box). Each one adds <b>${daysText(PREMIUM.daysPerXanax || 14)}</b>, on top of the time you have. It's added automatically the next time the site owner is on Torn. <b>A Xanax without that message isn't counted.</b></p>`}
      ${!premOn() && PREMIUM.until ? `<p>Your older purchases are kept for 30 days after premium ends, in case you come back.</p>` : ''}`;
  }
  function premNotice() {
    if (!PREMIUM || !ME || premForever()) return '';
    const left = PREMIUM.until - premNow();
    let key = '', text = '';
    if (premOn() && left > 3 * 86400 && premTrial()) { key = 'welcome:' + PREMIUM.trialEnds; text = `⭐ <b>Premium is on</b>, free for ${daysText(premLeft())}: your list now covers 3 months of purchases, and you can do bazaar runs (▶ Run). See ⚙ Settings › Premium.`; }
    else if (premOn() && left <= 3 * 86400) { key = 'soon:' + PREMIUM.until; text = `⭐ Your ${premTrial() ? 'free trial' : 'premium'} ends in <b>${daysText(premLeft())}</b>. To keep premium (3 months of history, and bazaar runs), send 1 Xanax to ${ownerText()} in Torn with the message <b>Gilded Compass</b> (each adds ${daysText(PREMIUM.daysPerXanax || 14)}).`; }
    else if (!premOn() && PREMIUM.until && premNow() - PREMIUM.until < 7 * 86400) { key = 'ended:' + PREMIUM.until; text = `⭐ Your premium ended. Your list shows the last 60 days again; older purchases are kept 30 days in case you come back. Send 1 Xanax to ${ownerText()} with the message <b>Gilded Compass</b> to restart it.`; }
    if (!key || ls.get('premDismiss', '') === key || (tourAt >= 0 && key.startsWith('welcome:'))) return '';
    return `<div class="notice prem"><span>${text}</span><button class="btn small" type="button" data-premok="${esc(key)}">OK</button></div>`;
  }
  $('notices').addEventListener('click', e => { const b = e.target.closest('[data-premok]'); if (!b) return; ls.set('premDismiss', b.dataset.premok); renderStatus(); });
  // ---------- welcome tour: what the site is, how it works, using the list, and premium (free for the first 2 weeks) ----------
  // Shown once on each device after signing in (gc_toured); ⚙ Settings › Help shows it again. A card above the list, not a pop-up.
  const sealDemo = kind => `<span class="seal ${kind}"><i></i>${SEAL[kind]}</span>`;
  function tourSteps() {
    const steps = [
      ['🧭 Welcome to Gilded Compass', `<p>Your own list of every bazaar you buy from in Torn, ranked by how much you buy there, showing which of them are <b>open right now</b>.</p>
        <p>It's read-only: nothing here ever acts in the game for you.</p>`],
      ['How it works', `<ul><li>Your 🧭 userscript reads your <b>Bazaar buy</b> log with your own Torn key and sends your purchases here. Only you can see them.</li>
        <li>It also checks whether those sellers' bazaars are open: ${sealDemo('open')} or ${sealDemo('closed')}.</li>
        <li>It keeps your list up to date by itself while Torn is open, so new purchases show up within a few minutes.</li></ul>`],
      ['Using your list', `<ul><li><b>Check now</b> takes a fresh look at who's open.</li>
        <li><b>Filters</b>: item types (plushies, flowers…), open or closed, visited or not. <b>Search</b> finds a seller, or an item you bought.</li>
        <li>Tap a seller's name to go to their bazaar. Their card glows for a while, so you can see where you've been.</li>
        <li><b>📌 Pin</b> keeps a seller at the top for good, <b>✎</b> adds a private note, and the red <b>−</b> takes a seller off your list.</li>
        <li><b>⚙</b> Settings: your premium, removed sellers, how long the glow lasts, light or dark.</li></ul>`]];
    if (PREMIUM) steps.push([premForever() ? '⭐ You have premium, always (you are the site owner)' : premOn() ? (premTrial() ? `⭐ Premium is on, free for ${daysText(premLeft())}` : `⭐ You have premium: ${daysText(premLeft())} left`) : '⭐ Premium',
      `<ul><li><b>3 months of purchase history</b> instead of ${PREMIUM.freeDays || 60} days. Your 🧭 fills in the older purchases by itself.</li>
        <li><b>Bazaar runs</b> (<b>▶ Run</b>, next to Check now): go through your sellers one after another, with a bar on Torn that takes you to the next open bazaar in one tap. Runs are premium only.</li></ul>
      <p>${premForever() ? `Players get it by sending you <b>1 Xanax</b> in Torn with the message <b>Gilded Compass</b> (each adds ${daysText(PREMIUM.daysPerXanax || 14)}). Everything else stays free.` : `${premOn() && premTrial() ? 'To keep it when the trial ends' : 'To get it or add to it'}: in Torn, send <b>1 Xanax</b> to ${ownerText()} with the message <b>Gilded Compass</b>. Each one adds ${daysText(PREMIUM.daysPerXanax || 14)}. Everything else stays free.`}</p>`]);
    return steps;
  }
  function renderTour(focus) {
    const box = $('tour'), steps = tourSteps();
    if (tourAt < 0 || !ME) { box.hidden = true; box.innerHTML = ''; return; }
    tourAt = Math.min(tourAt, steps.length - 1);
    const [title, body] = steps[tourAt], last = tourAt === steps.length - 1;
    box.innerHTML = `<div class="tour-head"><span class="tour-step">Welcome tour · ${tourAt + 1} of ${steps.length}</span>${last ? '' : '<button class="tour-skip" type="button" data-tour="skip">Skip</button>'}</div>
      <h3>${title}</h3>${body}
      <div class="tour-foot"><span class="tour-dots" aria-hidden="true">${steps.map((_, i) => `<i class="${i === tourAt ? 'on' : ''}"></i>`).join('')}</span>
        <span>${tourAt ? '<button class="btn small" type="button" data-tour="back">Back</button> ' : ''}<button class="btn small gold" type="button" data-tour="next">${last ? 'Got it' : 'Next'}</button></span></div>`;
    box.hidden = false;
    if (focus) { const b = box.querySelector('[data-tour="next"]'); if (b) b.focus({ preventScroll: true }); }
  }
  function openTour() { tourAt = 0; renderTour(); renderStatus(); }
  function closeTour(seenAll) {
    ls.set('toured', 1);
    if (seenAll && PREMIUM && premTrial()) ls.set('premDismiss', 'welcome:' + PREMIUM.trialEnds); // the last step said it all
    tourAt = -1; renderTour(); renderStatus();
  }
  $('tour').addEventListener('click', e => {
    const b = e.target.closest('[data-tour]'); if (!b) return;
    const act = b.dataset.tour, n = tourSteps().length;
    if (act === 'skip') return closeTour(false);
    if (act === 'back') tourAt = Math.max(0, tourAt - 1);
    else if (tourAt >= n - 1) return closeTour(true);
    else tourAt++;
    renderTour(true);
    const r = $('tour').getBoundingClientRect(); if (r.top < 0) window.scrollBy(0, r.top - 8); // keep the card's top in view
  });
  $('tourBtn').addEventListener('click', () => { $('backBtn').click(); openTour(); window.scrollTo(0, 0); });

  /* ---------- ▶ bazaar runs (premium) ---------- */
  // Go through sellers one after another on Torn. The page hands the 🧭 userscript (0.5.20+) the sellers, in the order they are
  // listed (up to 300), and opens the first one known to be open; on Torn the userscript's bar has Next bazaar ▶ (to the next
  // open one; one tap = one page load), Skip, ◀, ☰ List, 📌 Pin and ✎ Note. Sellers visited in a run count as visited here too.
  // Saved runs keep the filters (item types, items, open/closed, visited, sort, search), on this device; starting one runs what
  // those filters show at that moment.
  let RUN = null, runOpen = false; // the run in progress, as the userscript tells it: { key, title, n, pos, seen, next }
  const RUN_MAX = 300;
  const usRuns = () => verAtLeast(usVersion(), '0.5.20');
  let savedRuns = (() => { const a = ls.get('runs', []); return Array.isArray(a) ? a.filter(x => x && typeof x.name === 'string' && x.f && typeof x.f === 'object').slice(0, 12) : []; })();
  const curFilters = () => ({ chips: [...st.chips], items: [...st.items], baz: st.baz, visit: st.visit, sort: st.sort, q: st.q.trim() });
  const SORT_LABEL = { rank: 'most bought from', i: 'most items', s: 'most spent', open: 'open first', visit: 'recently visited', name: 'name A–Z' };
  function filterText(f) {
    const parts = (f.chips || []).concat((f.items || []).map(itemName));
    if (f.baz === 'open') parts.push('open'); else if (f.baz === 'closed') parts.push('closed');
    if (f.visit === 'yes') parts.push('visited'); else if (f.visit === 'no') parts.push('not visited');
    if (f.q) parts.push(`"${f.q}"`);
    return (parts.length ? parts.join(' + ') : 'your whole list') + ' · ' + (SORT_LABEL[f.sort] || SORT_LABEL.rank);
  }
  // The list for these filters, without changing what's on screen.
  function listFor(f) {
    const keep = { q: st.q, chips: st.chips, items: st.items, baz: st.baz, visit: st.visit, sort: st.sort };
    Object.assign(st, { q: String(f.q || ''), chips: new Set(f.chips || []), items: new Set((f.items || []).map(Number)),
      baz: ['open', 'closed'].includes(f.baz) ? f.baz : 'any', visit: ['yes', 'no'].includes(f.visit) ? f.visit : 'any', sort: SORT_LABEL[f.sort] ? f.sort : 'rank' });
    try { return compute(); } finally { Object.assign(st, keep); }
  }
  // A run of these cards: the sellers in order, what this page knows of them, and where to start (the first one known to be
  // open; else the first not known to be closed).
  // For the bar on Torn, each seller comes with its rank on your list, top item types (icon, how many), your note and pin; and
  // your regulars that aren't in the run come along too (the bar offers one that opens during the run).
  function runPlan(rows, title) {
    rows = rows.slice(0, RUN_MAX);
    const ids = rows.map(x => x.s.id), inRun = new Set(ids), known = {}, names = {}, info = {};
    const byId = new Map(listFor({}).map(x => [x.s.id, x]));
    const watch = regulars().map(s => s.id).filter(id => !inRun.has(id)).slice(0, 15);
    const about = (id, x) => ({ r: x && x.v[0] ? x.rank : 0, t: x ? topTypes(x.s, 2).map(([t, c]) => [icon(t), c[1], t]) : [], n: notes[id] || '', p: pinned(id) ? 1 : 0 });
    rows.forEach(x => { info[x.s.id] = about(x.s.id, x); });
    watch.forEach(id => { info[id] = about(id, byId.get(id)); });
    for (const id of ids.concat(watch)) {
      const b = baz(id), l = latest(id), nm = nameOf(id);
      if (l && (b === 'open' || b === 'closed')) known[id] = [b === 'open' ? 1 : 0, Math.round(l.at)];
      if (nm) names[id] = nm;
    }
    const first = ids.find(id => baz(id) === 'open') || ids.find(id => baz(id) !== 'closed') || 0;
    return { title, ids, watch, known, names, info, first, open: ids.filter(id => baz(id) === 'open').length };
  }
  const runTitle = f => { const t = filterText(f).split(' · ')[0]; return t.charAt(0).toUpperCase() + t.slice(1); }; // e.g. "Plushie + open", "Your whole list"
  function readRun() {
    let r = null; try { r = JSON.parse(usAttr('data-gc-run') || 'null'); } catch (e) { /* none */ }
    RUN = r && typeof r === 'object' && Number(r.n) > 0 ? r : null;
    if (RUN && RUN.seen && typeof RUN.seen === 'object') { // sellers visited in the run count as visited on this device
      let changed = false;
      for (const [k, t] of Object.entries(RUN.seen)) {
        const id = Number(k), at = Number(t);
        if (id > 0 && at > (visits[id] || 0) && at <= Date.now() + 60000) { visits[id] = at; changed = true; }
      }
      if (changed) { ls.set('visits', visits); if (st.sort === 'visit') renderSoon(); else refreshGlow(); }
    }
    // pins and notes changed on the bar on Torn (each once): the note text is kept here, the pin is already on the site
    if (RUN && RUN.edits && typeof RUN.edits === 'object') {
      const done = ls.get('runEd', {}), from = done && done.key === RUN.key ? Number(done.at) || 0 : 0;
      let upto = from, changed = false;
      for (const [k, e] of Object.entries(RUN.edits)) {
        const id = Number(k); if (!(id > 0) || !e || !(Number(e.at) > from)) continue;
        upto = Math.max(upto, Number(e.at));
        const kp = Object.assign({ pin: 0, note: 0, hide: 0 }, KEEPS.get(id));
        if (typeof e.n === 'string') { if (e.n.trim()) notes[id] = e.n.trim().slice(0, 200); else delete notes[id]; kp.note = notes[id] ? 1 : 0; changed = true; }
        if (e.p === 0 || e.p === 1) { kp.pin = e.p; changed = true; }
        KEEPS.set(id, kp);
      }
      if (upto > from) ls.set('runEd', { key: RUN.key, at: upto });
      if (changed) { ls.set('notes', notes); renderSoon(); }
    }
    renderRunBtn(); if (runOpen) renderRun();
  }
  document.addEventListener('gc:run', readRun); // the userscript says how the run stands (when asked, and when it changes)
  function renderRunBtn() {
    const b = $('runBtn'); if (!b) return;
    b.innerHTML = '▶<span class="rl"> Run</span>' + (RUN ? `<span class="rp"> ${Math.max(0, Number(RUN.pos) + 1)}/${RUN.n}</span>` : ''); // (phones: ▶ and how far)
    b.classList.toggle('on', !!RUN);
    b.setAttribute('aria-expanded', String(runOpen));
  }
  function renderRun() {
    const box = $('runbox'); if (!box) return;
    box.hidden = !runOpen; if (!runOpen) { box.innerHTML = ''; return; }
    const nameIn = $('runName'), typed = nameIn ? nameIn.value : '', typing = nameIn && document.activeElement === nameIn;
    fillRun(box);
    const ni = $('runName'); if (ni && typed) ni.value = typed; if (ni && typing) ni.focus({ preventScroll: true });
  }
  function fillRun(box) {
    const head = `<div class="rb-head"><h3>▶ Bazaar runs</h3><button class="tour-skip" type="button" data-runclose>Close</button></div>`;
    if (!premOn()) {
      box.innerHTML = head + `<p>Go through your sellers one after another: a bar on Torn takes you to the next <b>open</b> bazaar with one tap. Run your whole list or just what your filters show, and save the runs you do often.</p>
        <p>Runs are part of <b>⭐ Premium</b>${PREMIUM ? ` (send 1 Xanax to ${ownerText()} in Torn with the message <b>Gilded Compass</b>; each adds ${daysText(PREMIUM.daysPerXanax || 14)})` : ''}.</p>
        <p><button class="btn small gold" type="button" data-runprem>See premium</button></p>`;
      return;
    }
    if (!usRuns()) {
      box.innerHTML = head + `<p>Runs need the <b>🧭 userscript 0.5.20</b> or newer${hasUserscript() ? ` (this device has ${esc(usVersion())})` : ''}. Greasy Fork updates it by itself, usually within a day, or update it now:</p>
        <p><a class="btn small gold" href="${GF}" target="_blank" rel="noopener noreferrer">Update the userscript</a></p>`;
      return;
    }
    // Each way to run says what it runs: with your filters (what the list shows now) or your whole list (no filters), how many
    // sellers that is (a run holds RUN_MAX: then "the first 300 of 353"), and how many were open at the last check.
    const filtered = filtering() || !!st.q.trim() || st.baz !== 'any' || st.visit !== 'any';
    const allRows = listFor({}), shown = runPlan(list, runTitle(curFilters())), all = runPlan(allRows, 'Your whole list');
    const size = (p, total) => (total > p.ids.length ? `the first ${fmt(p.ids.length)} of ${fmt(total)} sellers (a run holds ${fmt(RUN_MAX)})` : `${fmt(p.ids.length)} seller${p.ids.length === 1 ? '' : 's'}`);
    const opens = p => (p.open === p.ids.length ? (p.ids.length === 1 ? 'open' : 'all open') : `${fmt(p.open)} of them open`) + ' at the last check' + (p.open < p.ids.length ? ' (closed ones are checked and skipped)' : '');
    const option = (kind, p, total, label, what, gold, more) => (p.ids.length ? `<div class="rb-opt"><a class="btn${gold ? ' gold' : ''}" data-run="${kind}" href="${p.first ? bazaar(p.first) : '#'}" target="_blank" rel="noopener noreferrer">▶ ${label}</a>
        <p class="rb-f">${what}: ${size(p, total)}, ${opens(p)}.${more || ''}</p></div>` : '');
    const [fWhat, fSort] = filterText(curFilters()).split(' · ');
    const rest = st.visit === 'no' && list.length > shown.ids.length ? ` Sellers you visit drop out of “not visited”, so starting again after this run takes the other ${fmt(list.length - shown.ids.length)}.` : '';
    const going = RUN ? `<div class="rb-now"><span>Run in progress: <b>${esc(RUN.title || 'bazaar run')}</b> · ${fmt(Object.keys(RUN.seen || {}).length)} of ${fmt(RUN.n)} visited</span>
        <span>${RUN.next ? `<a class="btn small gold" data-rungo href="${bazaar(RUN.next)}" target="_blank" rel="noopener noreferrer">Carry on ▸</a> ` : ''}<button class="btn small" type="button" data-runend>End run</button></span></div>` : '';
    box.innerHTML = head + going + `<div class="rb-go">${filtered
      ? option('shown', shown, list.length, 'Start run with your filters', `<b>${esc(fWhat)}</b> (order: ${esc(fSort)})`, true, rest)
        + option('all', all, allRows.length, 'Run your whole list instead', `No filters, everyone on your list (order: ${SORT_LABEL.rank})`, false)
      : option('shown', shown, list.length, 'Start run', `Your whole list (order: ${esc(fSort)})`, true)}</div>
      <p class="rb-how"><b>On Torn</b>, a bar at the bottom takes you through the run, in this order. <b>Next bazaar ▶</b> marks the seller visited and goes to the next open one, <b>Skip</b> goes on without marking, <b>◀</b> goes back and <b>☰ List</b> shows the whole run. You can pin or note a seller from the bar, and it tells you when a closed seller (or one of your regulars) opens. Drag <b>⠿</b> to move the bar.</p>
      ${!shown.ids.length ? '<p class="rb-msg">Nothing is shown with these filters, so there is nothing to run.</p>' : ''}
      <p class="rb-msg" id="runMsg" role="status"></p>
      <div class="rb-sec"><b>Saved runs</b> <span>(your filters, kept on this device)</span></div>
      ${savedRuns.length ? `<div class="rb-saved">${savedRuns.map((r, i) => `<div class="rb-row"><a class="btn small" data-run="saved:${i}" href="#" target="_blank" rel="noopener noreferrer">▶ ${esc(r.name)}</a><span class="rb-f">${esc(filterText(r.f))}</span><button class="linkbtn" type="button" data-rundel="${i}" aria-label="Delete the saved run ${esc(r.name)}">Delete</button></div>`).join('')}</div>` : '<p class="rb-f">None yet. Pick filters (an item type, Open…), then save them here as a run you can start again in one tap.</p>'}
      <div class="rb-save"><input id="runName" maxlength="40" placeholder="Name, e.g. Plushie run" aria-label="Name for this run"><button class="btn small" type="button" data-runsave${savedRuns.length >= 12 ? ' disabled title="12 saved runs at most: delete one first"' : ''}>Save these filters</button></div>`;
  }
  function openRun(on) { runOpen = on; renderRun(); renderRunBtn(); if (on) document.dispatchEvent(new Event('gc:runget')); }
  $('runBtn').addEventListener('click', () => openRun(!runOpen));
  $('runbox').addEventListener('click', e => {
    const msg = t => { const m = $('runMsg'); if (m) m.textContent = t; };
    if (e.target.closest('[data-runclose]')) return openRun(false);
    if (e.target.closest('[data-runprem]')) { openRun(false); showSettings(true); window.scrollTo(0, 0); return; }
    if (e.target.closest('[data-runend]')) { document.dispatchEvent(new Event('gc:runend')); return; }
    if (e.target.closest('[data-runsave]')) {
      const name = ($('runName').value || '').trim().slice(0, 40) || filterText(curFilters()).split(' · ')[0];
      savedRuns = savedRuns.filter(r => r.name !== name).concat({ name, f: curFilters() }).slice(-12);
      ls.set('runs', savedRuns); renderRun(); return;
    }
    const del = e.target.closest('[data-rundel]');
    if (del) { savedRuns.splice(Number(del.dataset.rundel), 1); ls.set('runs', savedRuns); renderRun(); return; }
    const go = e.target.closest('[data-rungo]');
    if (go) { if (RUN && RUN.next) { visits[RUN.next] = Date.now(); ls.set('visits', visits); refreshGlow(); } return; }
    const a = e.target.closest('a[data-run]'); if (!a) return;
    // the run is worked out again now (the list may have changed since the box was drawn), and the link goes to its first stop
    const kind = a.dataset.run, sv = kind.startsWith('saved:') ? savedRuns[Number(kind.slice(6))] : null;
    if (!premOn() || !usRuns() || (kind.startsWith('saved:') && !sv)) { e.preventDefault(); return; }
    const p = kind === 'all' ? runPlan(listFor({}), 'Your whole list') : sv ? runPlan(listFor(sv.f), sv.name) : runPlan(list, runTitle(curFilters()));
    if (!p.first) { e.preventDefault(); msg(p.ids.length ? 'All of these sellers were closed at the last check. Press Check now for a fresh look.' : 'Nothing to run: no sellers match these filters.'); return; }
    a.href = bazaar(p.first);
    const de = document.documentElement;
    de.setAttribute('data-gc-runstart', JSON.stringify({ key: Date.now().toString(36), title: p.title, ids: p.ids, watch: p.watch, known: p.known, names: p.names, info: p.info, until: PREMIUM.until }));
    document.dispatchEvent(new Event('gc:runstart')); // the userscript keeps it (and answers with gc:run)
    visits[p.first] = Date.now(); ls.set('visits', visits); refreshGlow();
  });
  $('runbox').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'runName') { e.preventDefault(); const b = $('runbox').querySelector('[data-runsave]'); if (b && !b.disabled) b.click(); } });
  // Status changes: update seals and names in place; only re-render when filters or sorting depend on them.
  function patchCards(changed) {
    // re-render when the list itself changes: a seller now without a bazaar leaves it, and one that has a bazaar again (or was
    // never shown) joins it; otherwise just update the cards in place
    const inList = new Set(list.map(x => x.s.id)), mine = id => DATA.sellers.some(s => s.id === id);
    if (st.baz !== 'any' || ['open', 'name'].includes(st.sort) || st.q || changed.some(id => baz(id) === 'none' ? inList.has(id) : !inList.has(id) && mine(id))) { renderSoon(); return; }
    for (const id of changed) {
      const c = document.querySelector(`.cardx[data-id="${id}"]`); if (!c) continue;
      c.querySelector('.seal').outerHTML = seal(id);
      const nm = nameOf(id), a = c.querySelector('.sl.nm');
      if (nm && a.textContent !== nm) { a.textContent = nm; a.classList.remove('unk'); }
    }
    if (Date.now() >= busyUntil) renderStrip();
    renderBearings(); renderStatus();
  }
  // Every 20 s (and after a visit or a change in ⚙): glow classes and "visited" text. Cards are replaced only when the Visited or
  // Not visited filter is on and someone moved between the two (a new visit, or a visit older than the glow time).
  function refreshGlow() {
    document.querySelectorAll('.cardx').forEach(c => {
      const id = Number(c.dataset.id), v = visitedAt(id);
      c.classList.toggle('hl', glowing(id));
      c.querySelector('.visit').textContent = v ? '✓ visited ' + agoMs(v) : '';
    });
    document.querySelectorAll('.reg').forEach(r => r.classList.toggle('hl', glowing(Number(r.dataset.id))));
    visitTitles();
    if (st.visit !== 'any' && compute().map(x => x.s.id).join() !== list.map(x => x.s.id).join()) renderSoon();
  }
  function visitTitles() { // the filter buttons say what counts as visited
    const b = document.querySelector('[data-visit="yes"]'), n = document.querySelector('[data-visit="no"]');
    if (b) b.title = `Opened from this list in the last ${spanText()} (the glow time in ⚙)`;
    if (n) n.title = `Not opened from this list in the last ${spanText()}`;
  }

  /* ---------- data ---------- */
  async function getJSON(url, opts) {
    opts = Object.assign({ cache: 'no-store' }, opts);
    opts.headers = Object.assign({}, opts.headers, token ? { Authorization: 'Bearer ' + token } : {});
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      if (!opts._again && usCanCheck() && await renewToken()) return getJSON(url, Object.assign({}, opts, { _again: true }));
      signedOut(); throw new Error('Please sign in');
    }
    if (!r.ok && !j.error) throw new Error('HTTP ' + r.status);
    return Object.assign(j, { _status: r.status });
  }
  // more = true: only purchases added since the last fetch (quicker, and light on the site's database).
  async function loadData(more) {
    const d = await getJSON('/api/data' + (more && LAST ? '?after=' + LAST : ''));
    if (d._status !== 200 || !Array.isArray(d.purchases)) throw new Error(typeof d.error === 'string' ? d.error : 'The site answered HTTP ' + d._status);
    ME = d.me || null;
    ownerButton(!!(ME && ME.owner));
    PREMIUM = d.premium || null;
    if (ME) { const who = `<b>${esc(ME.name || 'player')}</b> [${Number(ME.uid) || ''}]`; $('whoName').innerHTML = who + premBadge(); $('svWho').innerHTML = who; }
    if (document.body.classList.contains('in-settings')) renderPremium();
    if (!(more && LAST)) { RAW = []; SEEN = new Set(); }
    for (const p of d.purchases || []) { // [ts, seller, items, cost_each, cost_total, log id]
      const id = p[5];
      if (id != null) { if (SEEN.has(id)) continue; SEEN.add(id); }
      RAW.push(p);
    }
    LAST = Number(d.last) || LAST;
    TOPS = d.tops || TOPS;
    if (Array.isArray(d.keeps)) setKeeps(d.keeps);
    ITEMS = d.items || {}; SETTINGS = Object.assign({ lookback: 60 }, d.settings);
    skew = d.now - Date.now() / 1000;
    build(d.lastUpload || 0);
    sendTops();
  }
  // Your top 100 sellers (in your history range): your 🧭 userscript checks these most often. The page works it out
  // and tells the site only when it changed.
  let topsBusy = false;
  async function sendTops() {
    const top = DATA.sellers.slice(0, 100).map(s => s.id);
    const have = new Set(TOPS);
    if (topsBusy || (top.length === have.size && top.every(id => have.has(id)))) return;
    topsBusy = true;
    try { const j = await getJSON('/api/tops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: top }) }); if (j.ok) TOPS = top; }
    catch (e) { /* tried again next time */ }
    topsBusy = false;
  }
  // Adds up the purchases inside your history range (Settings → Purchase history), here in the browser.
  function build(up) {
    const days = Number(SETTINGS.lookback) || 0;
    const start = days ? serverNow() - days * 86400 : 0;
    INRANGE = RAW.filter(p => (!start || p[0] >= start) && !removed(Number(p[1]))); PICKED = null;
    const A = GCAgg.aggregate(INRANGE, ITEMS);
    const have = new Set(A.sellers.map(x => x.id)); // pinned or noted sellers with no buys in the 60 days still get a card
    for (const [id, k] of KEEPS) if (!have.has(id) && !k.hide && (k.pin || k.note)) A.sellers.push({ id, last: 0, tot: [0, 0, 0], t: {}, kept: true });
    DATA = { sellers: A.sellers, purchases: A.count, first: A.first, last: A.last, lastUpload: up };
    lastUpload = up;
    const day = t => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const range = days ? ` (last ${LOOKBACK_LABEL[days]})` : '';
    $('tagline').textContent = DATA.purchases ? `${fmt(DATA.purchases)} bazaar purchases since ${day(DATA.first)}${range}` : 'Every bazaar you buy from';
  }
  const LOOKBACK_LABEL = { 30: '30 days', 60: '60 days', 90: '3 months', 180: '6 months', 365: 'year', 0: 'all' };
  async function poll() {
    try {
      polledAt = Date.now();
      const j = await getJSON('/api/status?since=' + since);
      if (j._status !== 200 || !Array.isArray(j.rows)) { // an error reply (e.g. a database limit), not a status update
        siteErr = typeof j.error === 'string' ? j.error : 'The site answered HTTP ' + j._status;
        renderStatus(); return;
      }
      if (siteErr && !DATA.purchases && !RAW.length) { siteErr = null; try { await loadData(); render(); } catch (e) { siteErr = e.message; renderStatus(); return; } }
      siteErr = null; offline = false; skew = j.now - Date.now() / 1000;
      if (j.until) since = Math.max(since, j.until);
      const changed = [];
      for (const [id, o, b, m, t, name, nt] of j.rows) {
        const old = STATUS.get(id);
        if (!old || old.t !== t || old.o !== o || old.name !== name) changed.push(id);
        STATUS.set(id, { o, b, m, t, name, nt });
        since = Math.max(since, t || 0, nt || 0);
      }
      if (j.lastUpload && j.lastUpload !== lastUpload) { await loadData(true); render(); return; }
      if (changed.length) patchCards(changed); else renderStatus();
    } catch (e) { offline = true; renderStatus(); }
  }

  // Every 5 s while you use the page; once a minute after 10 minutes without a tap, scroll or key (no need to poll an idle page).
  let activeAt = Date.now(), polledAt = 0;
  ['pointerdown', 'keydown', 'scroll', 'focus'].forEach(t => window.addEventListener(t, () => { const idle = Date.now() - activeAt > 600000; activeAt = Date.now(); if (idle && token) poll(); }, { passive: true, capture: true }));

  /* ---------- check now: the bazaars on screen (sellers you bought from) ---------- */
  function idsOnScreen() {
    const cards = [...document.querySelectorAll('.cardx')];
    const h = window.innerHeight;
    let first = cards.findIndex(c => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < h; });
    if (first < 0) first = 0;
    return cards.slice(first, first + 30).map(c => Number(c.dataset.id));
  }
  /* ---------- the 🧭 userscript on this page (required: it reads your log and checks bazaars with your own key) ---------- */
  // It marks the page with data-gc-userscript="<version>" and answers events: ask -> answer, with the result in an attribute.
  const usAttr = a => document.documentElement.getAttribute(a) || '';
  const usVersion = () => usAttr('data-gc-userscript');
  const hasUserscript = () => !!usVersion();
  const verAtLeast = (v, min) => {
    const a = String(v).split('.').map(Number), b = min.split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return true;
  };
  const usCanCheck = () => hasUserscript() && verAtLeast(usVersion(), '0.5.0'); // 0.5.0: bazaar checks and sign-in through it
  const checkedAt = () => Number(usAttr('data-gc-checkedat')) || 0; // when it last checked bazaars (this browser's clock)
  function bridge(ask, answer, attr, waitMs) {
    return new Promise(resolve => {
      const de = document.documentElement;
      const done = r => { clearTimeout(timer); document.removeEventListener(answer, onDone); resolve(r); };
      const onDone = () => { let r = {}; try { r = JSON.parse(de.getAttribute(attr) || '{}'); } catch (e) { /* ignore */ } de.removeAttribute(attr); done(r); };
      const timer = setTimeout(() => done({ timeout: true }), waitMs);
      document.addEventListener(answer, onDone);
      document.dispatchEvent(new Event(ask));
    });
  }
  const readLogViaUserscript = ms => bridge('gc:sync', 'gc:synced', 'data-gc-sync-result', ms);
  function checkViaUserscript(ids, ms) {
    document.documentElement.setAttribute('data-gc-check-ids', JSON.stringify(ids));
    return bridge('gc:check', 'gc:checked', 'data-gc-check-result', ms);
  }
  // Sign-in comes from the userscript (it holds your key): first the token it already has, else it signs in again.
  function tokenFromUserscript() {
    const de = document.documentElement;
    de.removeAttribute('data-gc-token');
    document.dispatchEvent(new Event('gc:token')); // answered straight away
    const t = de.getAttribute('data-gc-token'); de.removeAttribute('data-gc-token');
    return /^[A-Za-z0-9_-]{20,100}$/.test(t || '') ? t : null;
  }
  let renewing = null;
  function renewToken() {
    if (!renewing) renewing = bridge('gc:signin', 'gc:signedin', 'data-gc-signin-result', 30000).then(r => {
      renewing = null;
      if (r && /^[A-Za-z0-9_-]{20,100}$/.test(r.token || '')) { token = r.token; ls.set('token', token); return token; }
      $('loginMsg').textContent = (r && r.error) || (r && r.timeout ? 'The 🧭 userscript did not answer.' : '');
      return null;
    });
    return renewing;
  }
  function waitForUserscript(ms) {
    return new Promise(resolve => {
      if (hasUserscript()) { resolve(true); return; }
      const de = document.documentElement;
      const mo = new MutationObserver(() => { if (hasUserscript()) { mo.disconnect(); clearTimeout(t); resolve(true); } });
      mo.observe(de, { attributes: true, attributeFilter: ['data-gc-userscript'] });
      const t = setTimeout(() => { mo.disconnect(); resolve(false); }, ms);
    });
  }
  // Once when the page opens: all your sellers (userscript 0.5.6+), or else the cards on screen that were never checked.
  let autoChecked = false;
  async function autoCheck() {
    if (autoChecked || !usCanCheck()) return;
    autoChecked = true;
    if (usAll()) { checkOnOpen(); return; }
    const ids = idsOnScreen().filter(id => baz(id) === 'unchecked' || !nameOf(id)).slice(0, 30);
    if (!ids.length) return;
    const r = await checkViaUserscript(ids, 90000);
    takeResults(r);
    if (!r.timeout) await poll();
  }
  async function checkNow() {
    const btn = $('checkBtn'), msg = $('checkMsg'), label = '⟳ Check now';
    btn.disabled = true; msg.textContent = '';
    const notes = [];
    let fresh = [];
    // userscript 0.5.6+: your regulars and the cards shown are checked straight away, while your log is read at the same time
    // (a player's check from the last 30 s counts); sellers new in the log join at the front once it is read
    if (hasUserscript() && usAll()) {
      const ids0 = [...new Set(regulars().map(s => s.id).concat(shownIds()))];
      requestChecks(ids0, { fast: ids0.length, within: RECENT_NOW, by: '' });
    }
    if (!hasUserscript()) notes.push('Check now needs the 🧭 userscript on this device');
    else {
      btn.textContent = 'Reading your log…';
      const r = await readLogViaUserscript(20000);
      if (r.error) notes.push(r.error);
      else if (r.timeout || r.busy) notes.push('Still reading your log; new sellers appear when it finishes');
      else if (r.added) {
        notes.push(`${fmt(r.added)} new purchase${r.added === 1 ? '' : 's'}`);
        fresh = (r.sellers || []).map(Number);
        try { await loadData(true); render(); } catch (e) { /* shown on the next poll */ }
      } else notes.push('No new purchases');
    }
    // then your userscript checks all your bazaars with your key: new sellers first, then your regulars, then the ones on screen
    const ids = [...new Set(fresh.concat(idsOnScreen()))].slice(0, 40);
    if (hasUserscript() && !usCanCheck()) notes.push('update the 🧭 userscript to check bazaars');
    else if (usAll()) {
      const text = notes.join(' · ');
      if (fresh.length) requestChecks(fresh, { fast: fresh.length, within: RECENT_NOW }); // new sellers go first
      CHK.by = text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
      if (!CHK.running) showCheck(); // the check already finished: show what the log read found with it
      btn.textContent = label; btn.disabled = false;
      return;
    } else if (ids.length && hasUserscript()) {
      btn.textContent = 'Checking bazaars…';
      const r = await checkViaUserscript(ids, 90000);
      takeResults(r);
      if (r.timeout) notes.push('still checking; the cards update as results arrive');
      else if (r.busy) notes.push('your 🧭 userscript is busy checking, try again in a moment');
      else {
        if (r.checked || !r.error) notes.push(`checked ${fmt(r.checked)} bazaar${r.checked === 1 ? '' : 's'}` + (r.changed ? ` (${fmt(r.changed)} changed)` : ''));
        if (r.error) notes.push(r.error);
      }
      await poll();
    }
    const text = notes.join(' · ');
    msg.textContent = text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
    btn.textContent = label; btn.disabled = false;
    setTimeout(() => { msg.textContent = ''; }, 10000);
  }

  /* ---------- events ---------- */
  ['rows', 'strip'].forEach(id => $(id).addEventListener('pointerdown', () => { busyUntil = Date.now() + 1500; }, true));
  let qT = null;
  $('q').addEventListener('input', e => { st.q = e.target.value; st.shown = PAGE; clearTimeout(qT); qT = setTimeout(render, 80); });
  document.addEventListener('keydown', e => {
    if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); $('q').focus(); }
  });
  $('filtersBtn').addEventListener('click', () => {
    const open = document.body.classList.toggle('filters-open');
    $('filtersBtn').setAttribute('aria-expanded', open);
  });
  $('checkBtn').addEventListener('click', checkNow);
  $('moreBtn').addEventListener('click', () => { st.shown += PAGE; render(); });
  // two sort boxes (toolbar on desktop, inside Filters on phones) kept in step
  $('sort2').innerHTML = $('sort').innerHTML;
  ['sort', 'sort2'].forEach(id => { $(id).value = st.sort; $(id).addEventListener('change', e => {
    st.sort = e.target.value; ls.set('sort', st.sort); $('sort').value = $('sort2').value = st.sort; render();
  }); });
  const syncSegs = () => { // the Open/Closed and Visited buttons show the filters in use (also the remembered ones on opening)
    document.querySelectorAll('[data-baz]').forEach(x => x.setAttribute('aria-pressed', x.dataset.baz === st.baz));
    document.querySelectorAll('[data-visit]').forEach(x => x.setAttribute('aria-pressed', x.dataset.visit === st.visit));
  };
  syncSegs(); visitTitles();
  document.querySelectorAll('[data-baz]').forEach(b => b.addEventListener('click', () => {
    st.baz = b.dataset.baz; st.shown = PAGE; saveFilters(); syncSegs(); render();
  }));
  document.querySelectorAll('[data-visit]').forEach(b => b.addEventListener('click', () => {
    st.visit = b.dataset.visit; st.shown = PAGE; saveFilters(); syncSegs(); render();
  }));
  $('empty').addEventListener('click', e => { if (e.target.closest('[data-clearall]')) $('clearFilters').click(); });
  $('clearFilters').addEventListener('click', () => {
    st.chips.clear(); st.items.clear(); st.baz = 'any'; st.visit = 'any'; st.shown = PAGE; saveFilters(); syncSegs();
    render();
  });
  // ---------- item search (free): any item you bought, from the search box or the Items box in Filters ----------
  // Suggestions come from your purchases in range (most bought first; names starting with what you typed first, or an item id).
  // A picked item shows only the sellers you bought it from, ranked by how many; several items (and item types) combine.
  let ITEMTOT = null;
  function itemTotals() { // item id -> [how many, purchases], over your purchases in range
    if (ITEMTOT && ITEMTOT.src === INRANGE) return ITEMTOT.m;
    const m = new Map();
    for (const p of INRANGE) {
      const seen = new Set();
      for (const [it, q] of p[2] || []) { const k = Number(it), v = m.get(k) || [0, 0]; v[0] += Number(q) || 0; if (!seen.has(k)) { v[1]++; seen.add(k); } m.set(k, v); }
    }
    ITEMTOT = { src: INRANGE, m };
    return m;
  }
  // seller -> item ids you bought from them (in range): the search box also finds sellers by an item's name
  function boughtItemNamed(seller, q) {
    if (q.length < 2) return false;
    if (!ITEMTOT || ITEMTOT.src !== INRANGE || !ITEMTOT.by) {
      itemTotals();
      const by = new Map();
      for (const p of INRANGE) { const s = Number(p[1]), set = by.get(s) || new Set(); for (const [it] of p[2] || []) set.add(Number(it)); by.set(s, set); }
      ITEMTOT.by = by;
    }
    const set = ITEMTOT.by.get(seller);
    if (set) for (const it of set) if (itemName(it).toLowerCase().includes(q)) return true;
    return false;
  }
  function itemMatches(text) {
    const q = String(text || '').trim().toLowerCase();
    if (!q || (q.length < 2 && !/^\d+$/.test(q))) return [];
    const out = [];
    for (const [id, v] of itemTotals()) {
      if (st.items.has(id)) continue;
      const nm = itemName(id).toLowerCase(), exact = String(id) === q;
      if (!exact && !nm.includes(q)) continue;
      out.push({ id, v, first: exact || (' ' + nm).includes(' ' + q) ? 0 : 1 }); // a word starting with it comes first
    }
    return out.sort((a, b) => a.first - b.first || b.v[0] - a.v[0] || a.id - b.id).slice(0, 8);
  }
  function showSug(input, box) {
    const list = itemMatches(input.value);
    box._list = list; box._sel = -1;
    if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = '<div class="h">Items you bought</div>' + list.map(x => `<button type="button" role="option" aria-selected="false" data-item="${x.id}">`
      + `<span class="ic">${icon(itemType(x.id))}</span><span class="nm">${esc(itemName(x.id))}</span><span class="n">${fmt(x.v[0])} bought</span></button>`).join('');
    box.hidden = false;
  }
  function pickItem(id, input, box) {
    st.items.add(Number(id)); st.shown = PAGE; box.hidden = true;
    input.value = ''; if (input === $('q')) st.q = '';
    saveFilters(); render();
  }
  function wireItemSearch(input, box) {
    input.addEventListener('input', () => showSug(input, box));
    input.addEventListener('focus', () => showSug(input, box));
    input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) box.hidden = true; }, 200)); // (not if you came straight back)
    input.addEventListener('keydown', e => {
      const list = box._list || [];
      if (box.hidden || !list.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        box._sel = (box._sel + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
        box.querySelectorAll('[role=option]').forEach((b, i) => b.setAttribute('aria-selected', String(i === box._sel)));
      } else if (e.key === 'Enter' && box._sel >= 0) { e.preventDefault(); pickItem(list[box._sel].id, input, box); }
      else if (e.key === 'Escape') box.hidden = true;
    });
    box.addEventListener('mousedown', e => e.preventDefault()); // the box stays open for the click
    box.addEventListener('click', e => { const b = e.target.closest('[data-item]'); if (b) pickItem(b.dataset.item, input, box); });
  }
  wireItemSearch($('q'), $('qSug'));
  wireItemSearch($('itemQ'), $('itemSug'));
  // the picked items: under the search box (always in view) and in Filters; ✕ takes one off
  function renderItems() {
    const chips = [...st.items].map(id => `<button class="chip ichip" data-unitem="${id}" aria-pressed="true" title="Show all items again (remove ${esc(itemName(id))})">`
      + `<span class="ic">${icon(itemType(id))}</span>${esc(itemName(id))}<b>✕</b></button>`).join('');
    $('itemBar').hidden = !st.items.size;
    $('itemBar').innerHTML = st.items.size ? `<span class="lbl">Item${st.items.size > 1 ? 's' : ''}:</span>${chips}` : '';
    $('itemChips').innerHTML = chips;
  }
  ['itemBar', 'itemChips'].forEach(k => $(k).addEventListener('click', e => {
    const b = e.target.closest('[data-unitem]'); if (!b) return;
    st.items.delete(Number(b.dataset.unitem)); st.shown = PAGE; saveFilters(); render();
  }));
  $('chips').addEventListener('click', e => {
    const c = e.target.closest('[data-chip]'); if (!c) return;
    const v = c.dataset.chip;
    if (!v) st.chips.clear(); else if (st.chips.has(v)) st.chips.delete(v); else st.chips.add(v); // several types combine
    st.shown = PAGE; saveFilters(); render();
  });
  const phoneQ = window.matchMedia('(max-width: 700px)');
  const setPh = () => { $('q').placeholder = phoneQ.matches ? 'Search' : 'Search a seller, id, note or item  ( / )'; };
  setPh(); if (phoneQ.addEventListener) phoneQ.addEventListener('change', setPh);
  $('span').value = String(span);
  $('span').addEventListener('change', e => { span = Number(e.target.value); ls.set('span', span); refreshGlow(); });
  $('resetHl').addEventListener('click', () => { resetAt = Date.now(); ls.set('resetAt', resetAt); refreshGlow(); });
  let armT = null;
  $('clearVisits').addEventListener('click', e => {
    const b = e.currentTarget;
    if (!b.classList.contains('armed')) {
      b.classList.add('armed'); b.textContent = 'Click again to clear';
      armT = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Clear visit marks'; }, 4000);
      return;
    }
    clearTimeout(armT); b.classList.remove('armed'); b.textContent = 'Clear visit marks';
    visits = {}; resetAt = 0; ls.set('visits', visits); ls.set('resetAt', 0);
    if (st.visit !== 'any' || st.sort === 'visit') render(); else refreshGlow();
  });
  // Visiting a seller: click or middle-click on their name or strip entry (both open their bazaar). Their [id] opens their
  // profile, not their bazaar, so it doesn't count. Only classes and text change.
  function markVisit(e) {
    const a = e.target.closest('a.sl'); if (!a || !/\/bazaar\.php/.test(a.getAttribute('href') || '')) return;
    if (e.type === 'auxclick' && e.button !== 1) return;
    const holder = a.closest('[data-id]'), id = Number(holder.dataset.id);
    visits[id] = Date.now(); ls.set('visits', visits);
    refreshGlow();
  }
  ['rows', 'strip'].forEach(id => { $(id).addEventListener('click', markVisit); $(id).addEventListener('auxclick', markVisit); });
  // Pins: pinned sellers are shown first and stay on your list for good (saved on the site, so every device sees them).
  async function keep(items) {
    try {
      const j = await getJSON('/api/keep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });
      if (j.error || !Array.isArray(j.keeps)) throw new Error(j.error || 'HTTP ' + j._status);
      setKeeps(j.keeps);
      return j;
    } catch (e) {
      $('checkMsg').textContent = 'Could not save that pin or note on the site: ' + e.message;
      setTimeout(() => { $('checkMsg').textContent = ''; }, 8000);
      return null;
    }
  }
  $('rows').addEventListener('click', async e => {
    const b = e.target.closest('[data-pin]'); if (!b) return;
    const id = Number(b.dataset.pin);
    b.disabled = true;
    await keep([[id, pinned(id) ? 0 : 1, null]]);
    b.disabled = false;
    render(); // pinned first (an unpinned seller with no buys in 60 days stays on screen until the next reload)
  });
  // Remove: the red − takes a seller off your list (on every device, until you buy from it again or restore it in ⚙ Settings).
  const removedCount = () => { let n = 0; for (const k of KEEPS.values()) if (k.hide) n++; return n; };
  let toastT = null;
  function toast(html, onUndo) {
    const t = $('toast'); clearTimeout(toastT);
    t.innerHTML = '<span>' + html + '</span>' + (onUndo ? '<button type="button" data-undo>Undo</button>' : ''); t.hidden = false;
    // on phones the progress message sits at the bottom of the screen: put the pop-up just above it, not on top of it
    const m = $('checkMsg'), r = m.textContent && getComputedStyle(m).position === 'fixed' ? m.getBoundingClientRect() : null;
    t.style.bottom = r ? (window.innerHeight - r.top + 8) + 'px' : '';
    const b = t.querySelector('[data-undo]');
    if (b) b.onclick = () => { t.hidden = true; onUndo(); };
    toastT = setTimeout(() => { t.hidden = true; }, 8000);
  }
  async function setRemoved(id, on) {
    if (on) { const nm = nameOf(id); if (nm) { removedNames[id] = nm; ls.set('removedNames', removedNames); } }
    const j = await keep([[id, null, null, on ? 1 : 0]]);
    if (!j) return false;
    if (!on) { delete removedNames[id]; ls.set('removedNames', removedNames); }
    build(lastUpload); render(); sendTops();
    if (document.body.classList.contains('in-settings')) renderRemoved();
    return true;
  }
  const removedName = id => nameOf(id) || (KEEPS.get(id) || {}).name || removedNames[id] || 'Player ' + id;
  const knownName = id => !!(nameOf(id) || (KEEPS.get(id) || {}).name || removedNames[id]);
  // Removed sellers whose name the site lost (before 2026-12-08 the daily cleanup deleted it): the 🧭 userscript (0.5.16+)
  // looks them up once (Torn's public player info, up to 50 at a time) and the site keeps them from then on.
  const NAMEASKED = new Set();
  async function lookUpRemovedNames(ids) {
    const want = ids.filter(id => !knownName(id) && !NAMEASKED.has(id)).slice(0, 50);
    if (!want.length || !hasUserscript() || !verAtLeast(usVersion(), '0.5.16')) return;
    want.forEach(id => NAMEASKED.add(id));
    document.documentElement.setAttribute('data-gc-names', JSON.stringify(want));
    const r = await bridge('gc:names', 'gc:named', 'data-gc-names-result', 90000);
    let n = 0;
    for (const [id, nm] of (r && Array.isArray(r.names) ? r.names : [])) {
      const k = KEEPS.get(Number(id)); if (!k || typeof nm !== 'string' || !nm) continue;
      k.name = nm; removedNames[Number(id)] = nm; n++;
    }
    if (n) { ls.set('removedNames', removedNames); if (document.body.classList.contains('in-settings')) renderRemoved(); }
  }
  $('rows').addEventListener('click', async e => {
    const b = e.target.closest('[data-rm]'); if (!b) return;
    const id = Number(b.dataset.rm);
    b.disabled = true;
    if (await setRemoved(id, true)) toast(`Removed <b>${esc(removedName(id))}</b>`, () => setRemoved(id, false));
    else b.disabled = false;
  });
  function renderRemoved() {
    const ids = [...KEEPS].filter(([, k]) => k.hide).map(([id]) => id).sort((a, b) => removedName(a).localeCompare(removedName(b)));
    $('removedList').innerHTML = ids.length
      ? ids.map(id => `<div class="rmrow"><span class="rmname"><a class="rmlink" href="${profile(id)}" target="_blank" rel="noopener noreferrer" title="Open their profile">${esc(removedName(id))}</a> <span class="rmid">[${id}]</span></span><button class="btn small" data-restore="${id}">Restore</button></div>`).join('')
      : '<p>None. Tap the red <span class="rm-ic">−</span> on a seller to remove it.</p>';
    lookUpRemovedNames(ids);
  }
  $('removedList').addEventListener('click', async e => {
    const b = e.target.closest('[data-restore]'); if (!b) return;
    b.disabled = true;
    if (!(await setRemoved(Number(b.dataset.restore), false))) b.disabled = false;
  });
  // Notes written on this device before pins existed: tell the site, so those sellers stay too (and come back if they dropped off).
  async function syncNotes() {
    const want = Object.keys(notes).map(Number).filter(id => id > 0 && notes[id] && !(KEEPS.get(id) || {}).note);
    const back = [];
    for (let i = 0; i < want.length; i += 200) {
      const j = await keep(want.slice(i, i + 200).map(id => [id, null, 1]));
      if (!j) return;
      back.push(...(j.added || []));
    }
    if (!want.length) return;
    build(lastUpload); render();
    if (back.length && usCanCheck()) { await checkViaUserscript(back.slice(0, 40), 90000); poll(); } // sellers back on the list: check them now
  }
  // Notes: edit in place on the card, saved in this browser (the site only learns that the seller has one).
  $('rows').addEventListener('click', e => {
    const b = e.target.closest('[data-note]'); if (!b) return;
    const id = Number(b.dataset.note), card = b.closest('.cardx');
    if (card.querySelector('.noteedit')) return;
    const old = card.querySelector('.note'); if (old) old.hidden = true;
    const inp = document.createElement('input');
    inp.className = 'noteedit'; inp.maxLength = 200; inp.value = notes[id] || ''; inp.placeholder = 'e.g. "cheap plushies, restocks Sundays"';
    card.appendChild(inp); inp.focus();
    let done = false;
    const finish = save => {
      if (done) return; done = true;
      const had = !!notes[id];
      if (save) { const v = inp.value.trim(); if (v) notes[id] = v; else delete notes[id]; ls.set('notes', notes); }
      if (had !== !!notes[id]) keep([[id, null, notes[id] ? 1 : 0]]); // a seller with a note stays on your list for good
      inp.remove();
      const n = notes[id];
      let div = card.querySelector('.note');
      if (n) { if (!div) { div = document.createElement('div'); div.className = 'note'; card.appendChild(div); } div.textContent = n; div.hidden = false; }
      else if (div) div.remove();
      b.textContent = n ? '✎ edit note' : '✎ add note';
    };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
  });
  window.addEventListener('scroll', () => { $('bartop').classList.toggle('stuck', window.scrollY > 120); }, { passive: true });
  window.addEventListener('storage', e => {
    if (e.key === 'gc_visits') { visits = ls.get('visits', {}); refreshGlow(); }
    if (e.key === 'gc_notes') { notes = ls.get('notes', {}); renderSoon(); }
  });

  /* ---------- colour mode: light, dark, or the same as the device ---------- */
  function setTheme(t) {
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    else { t = 'system'; document.documentElement.removeAttribute('data-theme'); }
    ls.set('theme', t);
    document.querySelectorAll('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeSet === t));
  }
  document.querySelectorAll('[data-theme-set]').forEach(b => b.addEventListener('click', () => setTheme(b.dataset.themeSet)));
  setTheme(ls.get('theme', 'system'));

  /* ---------- settings page (⚙): a page of its own inside this one ---------- */
  function showSettings(on) {
    document.body.classList.toggle('in-settings', on);
    $('settingsView').hidden = !on;
    $('cogBtn').setAttribute('aria-pressed', on);
    if (on) { fillSettings(); window.scrollTo(0, 0); }
  }
  // ---------- owner dashboard: the button exists only for the site owner (the site says so in /api/data, and checks every
  // dashboard request again); its code (admin.js) is loaded only when that button is used ----------
  function ownerButton(on) {
    let b = document.getElementById('ownerBtn');
    if (!on) { if (b) b.remove(); if (window.GCAdmin) window.GCAdmin.close(); return; }
    if (b) return;
    b = document.createElement('button');
    b.id = 'ownerBtn'; b.className = 'cog'; b.type = 'button'; b.title = 'Owner dashboard'; b.setAttribute('aria-label', 'Owner dashboard'); b.textContent = '🛠';
    $('cogBtn').before(b);
    b.addEventListener('click', openOwner);
  }
  let adminLoading = null;
  function openOwner() {
    if (!ME || !ME.owner) return;
    window.GCOwnerAPI = { getJSON, esc, fmt, money, profile, me: () => ME };
    if (!adminLoading) adminLoading = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = '/admin.js'; s.onload = res; s.onerror = () => { adminLoading = null; rej(); };
      document.body.appendChild(s);
    });
    adminLoading.then(() => window.GCAdmin && window.GCAdmin.open()).catch(() => toast('Could not load the owner dashboard. Try again.'));
  }
  $('cogBtn').addEventListener('click', () => {
    if (document.body.classList.contains('in-settings')) { history.back(); return; }
    history.pushState({ gc: 'settings' }, '', '#settings'); showSettings(true);
  });
  $('backBtn').addEventListener('click', () => {
    if (history.state && history.state.gc === 'settings') history.back();
    else { history.replaceState(null, '', location.pathname + location.search); showSettings(false); }
  });
  window.addEventListener('popstate', () => showSettings(location.hash === '#settings' && !!token));
  function fillSettings() {
    const v = document.documentElement.getAttribute('data-gc-userscript');
    const gf = '<a href="https://greasyfork.org/en/scripts/605140-gilded-compass" target="_blank" rel="noopener noreferrer" style="color:var(--gold)">Greasy Fork ↗</a>';
    const ck = checkedAt(), ke = usAttr('data-gc-keyerr');
    $('usStatus').innerHTML = !v ? 'Not on this device. This page needs it: ' + gf
      : !usCanCheck() ? `On this device: <b>version ${esc(v)}</b>. Please update it (${gf}) so it can check bazaars with your key.`
      : `On this device: <b>version ${esc(v)}</b>. With your own key it sends your new purchases (every 15 minutes while Torn is open) and checks bazaars from this page only: your regulars and the cards shown when it opens, more cards as you show more, and again when you press Check now (one call per seller, at most 60 a minute; nothing on a timer). A seller you or another player checked in the last few minutes isn't checked again: that answer is used (30 seconds for Check now).`
        + (ck ? ` Last check ${esc(agoMs(ck))}.` : '') + (ke ? ` <b>${esc(ke)}</b>` : '');
    $('resetPosRow').hidden = !v;
    $('usMsg').textContent = ''; $('debugMsg').textContent = '';
    renderRemoved(); renderPremium();
  }
  $('resetPos').addEventListener('click', () => {
    document.dispatchEvent(new Event('gc:resetpos'));
    $('usMsg').textContent = document.documentElement.getAttribute('data-gc-resetpos')
      ? 'Done: the 🧭 button goes back to its starting spot next time a Torn page loads.' : 'The userscript did not answer. Update it and try again.';
  });
  // Debug sample: what this page sees, plus what the userscript on this device knows (never a key).
  $('debugBtn').addEventListener('click', () => {
    const de = document.documentElement;
    let us = 'not on this device';
    if (de.getAttribute('data-gc-userscript')) {
      document.dispatchEvent(new Event('gc:debug')); // answered straight away, so copying still counts as part of this tap
      try { us = JSON.parse(de.getAttribute('data-gc-debug') || 'null') || 'no answer (update the userscript)'; } catch (e) { us = 'unreadable answer'; }
    }
    let checked = 0; for (const s of DATA.sellers) { const x = STATUS.get(s.id); if (x && x.t) checked++; }
    const sample = {
      page: { me: ME && ME.uid, lookbackDays: Number(SETTINGS.lookback) || 0, storedPurchases: RAW.length, shownPurchases: DATA.purchases,
        sellers: DATA.sellers.length, checked, hiddenNoBazaar, first: DATA.first, last: DATA.last, lastUpload,
        checkedAt: checkedAt() || null, keyErr: usAttr('data-gc-keyerr') || null, siteErr,
        itemTypes: Object.keys(ITEMS).length, screen: [window.innerWidth, window.innerHeight] },
      userscript: us
    };
    const text = JSON.stringify(sample, null, 1).replace(/key=[A-Za-z0-9]+/g, 'key=HIDDEN');
    const out = $('debugOut'); out.value = text; out.hidden = false;
    const done = ok => { $('debugMsg').textContent = ok ? 'Copied. Paste it wherever you need it.' : 'Select the text below and copy it.'; if (!ok) { out.focus(); out.select(); } };
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(() => done(true), () => done(legacyCopy(out))); return; } } catch (e) { /* fall through */ }
    done(legacyCopy(out));
  });
  function legacyCopy(ta) { try { ta.focus(); ta.select(); return document.execCommand('copy'); } catch (e) { return false; } }
  $('svTos').appendChild($('login').querySelector('.tos').cloneNode(true));

  /* ---------- sign in ---------- */
  function showApp(on) {
    $('login').hidden = on; $('app').hidden = !on; $('who').hidden = !on; $('cogBtn').hidden = !on;
    if (!on) showSettings(false);
  }
  // The screen shown instead of the list: looking for the userscript, not installed, not set up, signed out, deleted.
  const GF = 'https://greasyfork.org/en/scripts/605140-gilded-compass';
  function showGate(kind, text) {
    const T = {
      wait: ['Opening your compass…', '<p>Looking for the 🧭 userscript on this device…</p>', ''],
      none: ['Gilded Compass needs the 🧭 userscript',
        `<p>This page lists the bazaars you buy from. The 🧭 userscript is what fills it: it reads your bazaar purchases and checks which of those bazaars are open, all with your own Torn key, so it has to be on the device you open this page on.</p>
        <ol><li>Install it from Greasy Fork (Tampermonkey on a computer; in Torn PDA, add it to PDA's userscripts).</li>
        <li>On Torn, tap 🧭 and paste your key ("Create the key for me" makes the right one).</li>
        <li>Tap 🧭 again: this page opens, signed in.</li></ol>`,
        `<a class="btn gold" href="${GF}" target="_blank" rel="noopener noreferrer">Install from Greasy Fork ↗</a>`],
      setup: ['Set up your 🧭 userscript',
        `<p>The userscript is here (version ${esc(usVersion())}) but has no Torn key yet. On Torn, tap 🧭 and paste your key ("Create the key for me" makes the right one), then tap 🧭 again to come back here signed in.</p>`,
        '<a class="btn gold" href="https://www.torn.com/" target="_blank" rel="noopener noreferrer">Open Torn ↗</a> <button class="btn" data-gate="retry">I\'ve done it</button>'],
      signedout: ['Signed out', '<p>Sign in again with the key in your 🧭 userscript.</p>', '<button class="btn gold" data-gate="retry">Sign in</button>'],
      key: ['Your Torn key needs a few more permissions',
        `<p>${esc(text || 'Your Torn key is missing some of what Gilded Compass needs.')}</p>
        <ol><li>On Torn, tap 🧭 (or hold it) to open its settings.</li>
        <li>Tap "Create the key for me" and create the key on Torn (it ticks everything needed: basic, log and bazaar under User; logtypes and items under Torn).</li>
        <li>Paste the new key in the 🧭 settings and tap Save. Your list opens once the key has everything.</li></ol>`,
        '<a class="btn gold" href="https://www.torn.com/" target="_blank" rel="noopener noreferrer">Open Torn ↗</a> <button class="btn" data-gate="retry">I\'ve done it</button>'],
      deleted: ['Your data is deleted',
        '<p>Everything this site kept for you is gone, except your premium if it is still running (it is there until it runs out if you come back) and a note that you had the free trial. To stop sending purchases, remove the 🧭 userscript too; otherwise it signs in again and sends them on its next sync.</p>',
        '<button class="btn" data-gate="retry">Sign in again</button>']
    }[kind];
    $('gateTitle').textContent = T[0]; $('gateBody').innerHTML = T[1]; $('gateActions').innerHTML = T[2];
    showApp(false);
  }
  $('gateActions').addEventListener('click', e => {
    if (!e.target.closest('[data-gate="retry"]')) return;
    $('loginMsg').textContent = ''; boot(true);
  });
  function signedOut(kind) {
    token = null; ls.set('token', null);
    ownerButton(false);
    tourAt = -1; $('tour').hidden = true;
    runOpen = false; RUN = null; renderRun(); renderRunBtn();
    DATA = EMPTY; RAW = []; ME = null; LAST = 0; SEEN = new Set(); TOPS = []; KEEPS = new Map(); FRESH.clear(); CHECKED.clear(); STATUS.clear(); since = 0; autoChecked = false;
    $('tagline').textContent = 'Every bazaar you buy from'; $('whoName').textContent = ''; $('svWho').textContent = ''; // nothing of the last person stays on screen
    $('rows').innerHTML = ''; $('strip').innerHTML = '';
    if (location.hash === '#settings') history.replaceState(null, '', location.pathname + location.search);
    showGate(kind || 'signedout');
  }
  async function start() {
    showApp(true);
    try { await loadData(); siteErr = null; } catch (e) { if (!token) return; siteErr = e.message; }
    await poll();
    render();
    autoCheck();
    syncNotes();
    if (ME && !ls.get('toured', 0) && tourAt < 0) openTour(); // first time here on this device
    readRun(); document.dispatchEvent(new Event('gc:runget')); // a bazaar run in progress (and who you visited in it)
    if (location.hash === '#settings') { history.replaceState({ gc: 'settings' }, '', '#settings'); showSettings(true); }
    if (started) return;
    started = true;
    setInterval(() => { if (!document.hidden && token && (Date.now() - activeAt < 600000 || Date.now() - polledAt > 60000)) poll(); }, 5000);
    setInterval(refreshGlow, 20000);
    setInterval(() => { if (!document.hidden && token) renderStatus(); }, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && token) { poll(); document.dispatchEvent(new Event('gc:runget')); } });
    setInterval(() => { if (!document.hidden && token) renderStrip(); }, 30000); // keeps "checked N ago" current
  }
  $('logoutBtn').addEventListener('click', async () => {
    try { await getJSON('/api/logout', { method: 'POST' }); } catch (e) { /* signed out anyway */ }
    signedOut();
  });
  let forgetT = null;
  $('forgetBtn').addEventListener('click', async e => {
    const b = e.currentTarget;
    if (!b.classList.contains('armed')) {
      b.classList.add('armed'); b.textContent = premForever() ? 'Click again to delete all your data (your premium stays: always on)' : premOn() ? `Click again to delete all your data (your premium stays: ${daysText(premLeft())} left)` : 'Click again to delete all your data from this site';
      forgetT = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Delete my data'; }, 5000);
      return;
    }
    clearTimeout(forgetT); b.classList.remove('armed'); b.textContent = 'Delete my data';
    try { await getJSON('/api/forget', { method: 'POST' }); } catch (err) { /* ignore */ }
    signedOut('deleted');
  });

  /* ---------- start ---------- */
  // Opened from the 🧭 button: the sign-in token arrives after # (never sent to any server), then is removed from the address.
  // A sign-in in the address (#t=..., from 🧭 userscripts before 0.5.15) is taken out of the address at once. It is used only
  // with a userscript too old to hand over its sign-in (before 0.5.0); otherwise the page asks your userscript, so a link made
  // by someone else can't sign this page into their account.
  let addrToken = null;
  function tokenFromAddress() {
    const hm = /[#&]t=([A-Za-z0-9_-]{20,100})/.exec(location.hash);
    if (!hm) return false;
    addrToken = hm[1]; history.replaceState(null, '', location.pathname + location.search);
    return true;
  }
  // The page only works with the 🧭 userscript on this device: wait a moment for it, then sign in through it.
  let booting = false;
  async function boot(again) {
    if (booting) return;
    booting = true;
    try {
      tokenFromAddress();
      const slow = setTimeout(() => { if (!hasUserscript()) showGate('wait'); }, 600);
      const has = await waitForUserscript(4000);
      clearTimeout(slow);
      if (!has) { showGate('none'); waitForUserscript(30 * 60000).then(ok => { if (ok) boot(); }); return; }
      if (usCanCheck()) {
        const t = tokenFromUserscript(); // the account whose key does the checking
        if (t) { if (t !== token) { token = t; ls.set('token', t); } }
        else if (again || !token) await renewToken(); // it has a key but no sign-in yet (or you pressed Sign in)
      } else if (addrToken) { token = addrToken; ls.set('token', token); } // a userscript before 0.5.0
      addrToken = null;
      if (!token) { showGate(again ? 'signedout' : 'setup'); return; }
      if (verAtLeast(usVersion(), '0.5.4')) { // does the key have everything the script needs? (Torn's key/info, via the userscript)
        const k = await bridge('gc:keycheck', 'gc:keychecked', 'data-gc-keycheck-result', 20000);
        if (k && Array.isArray(k.missing) && k.missing.length) { showGate('key', k.text); return; }
        if (k && k.wrong) { showGate('key', k.error); return; }
      }
      await start();
    } finally { booting = false; }
  }
  window.addEventListener('hashchange', () => { if (/[#&]t=/.test(location.hash)) boot(); }); // a 🧭 link opened in a tab that already shows this page
  boot();
})();
