// ==UserScript==
// @name         Gilded Compass
// @namespace    gilded-compass
// @version      0.5.22
// @description  Ranks the Torn bazaar sellers you buy from and shows whose bazaar is open. Reads your bazaar purchases and checks those sellers' bazaars with your own key, and sends the results to the Gilded Compass site (only you see your purchases). Read-only, never acts in the game.
// @author       MysteryDryad
// @antifeature  payment Premium (3 months of history, and bazaar runs) after a free 2-week trial: a Xanax sent to the site owner in Torn with the message "Gilded Compass"
// @homepageURL  https://github.com/MysteryDryad/Gilded-Compass
// @supportURL   https://github.com/MysteryDryad/Gilded-Compass/issues
// @match        https://www.torn.com/*
// @match        https://gilded-compass.mysterydryad.workers.dev/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.torn.com
// @connect      gilded-compass.mysterydryad.workers.dev
// @updateURL    https://update.greasyfork.org/scripts/605140/Gilded%20Compass.user.js
// @downloadURL  https://update.greasyfork.org/scripts/605140/Gilded%20Compass.user.js
// @run-at       document-idle
// ==/UserScript==

/*
 * GILDED COMPASS (Torn PDA and Tampermonkey/Violentmonkey)
 *
 * What it does
 * - 🧭 button on Torn: tap opens the Gilded Compass site, signed in as you. Hold it (or use the Tampermonkey menu) for your key.
 *   Everything else (how far back to look, debug sample, delete data) is under ⚙ on the Gilded Compass page.
 *   Drag it anywhere (phone and computer); where you leave it is remembered. It steps aside while a Torn pop-up (chat, menu) covers it.
 * - On the Gilded Compass page, "Check now" asks this script to read your log for new purchases first (no button there).
 * - Bazaar runs (premium): start one on the Gilded Compass page (▶ Run). On Torn a bar then shows the run (name, "4 of 23",
 *   time, progress), the seller (rank, name, item icons, open/closed), your note with quick 📌 Pin / ✎ Note, ◀ back, Skip and
 *   Next bazaar ▶, and ☰ List to jump to anyone (keys on a computer: ← S →; drag ⠿ to move the bar). Next goes to the
 *   next seller whose bazaar is open: it checks the next few with your key while you look, again about every minute, and
 *   once more when you tap if that look is over 30 seconds old. A closed seller that opens (or a regular of yours) is
 *   offered ("just opened"). Each tap or key is one page load; it never moves by itself. ✕ (tapped twice) ends it.
 * - In the background (when you tap 🧭, and every 15 minutes while Torn is open) it reads YOUR new "Bazaar buy"
 *   log entries (bazaar purchases only) and sends them to the site, where only you can see them.
 * - It checks whether the bazaars of sellers you bought from are open (and their names), with YOUR key, only from your Gilded
 *   Compass list: your regulars and the cards shown when it opens, more cards when you show more, and again when you press
 *   Check now (one Torn call per seller for its bazaar and name; at most 60 calls a minute, as your key's 100 a minute are
 *   shared with Torn PDA and your other scripts). A seller another player checked in the last few minutes is not checked
 *   again: their answer is used.
 *   These are public Torn facts; the site keeps them and shares them with other players who buy from the same sellers.
 *
 * Privacy and safety
 * - Read-only: it never performs game actions, clicks or purchases for you.
 * - Your Torn API key (Custom: user basic, log, bazaar; torn logtypes, items) is stored only on this device, and never on the
 *   Gilded Compass page itself. It is sent to api.torn.com, and to the Gilded Compass site when you sign in, to confirm who
 *   you are (the site does not store it). A sign-in lasts 180 days, or until you sign out or delete your data. In Torn PDA
 *   it can use PDA's key.
 * - Premium (free 2-week trial for everyone, then a Xanax sent to the site owner in Torn with the message "Gilded Compass"):
 *   3 months of history instead of 60 days, and bazaar runs (premium only). On the site owner's own
 *   account only, this script also reads the owner's "Item receive" log to see who sent one.
 */
(function () {
  'use strict';

  /* ===================== environment helpers ===================== */
  const NS = 'gc_';
  const PDA_KEY = '###PDA-APIKEY###';
  const IN_PDA = PDA_KEY[0] !== '#';
  const VERSION = '0.5.22'; // keep equal to @version above (test.js checks this)
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const PAUSE = 400;                // ms between log pages (the Torn limiter below keeps the overall pace)
  const AUTO_EVERY = 15 * 60000;    // background sync interval while Torn is open
  const HISTORY_DAYS = 60;          // the site keeps the last 60 days of purchases for everyone, so it never reads further back
  const CHUNK = 1000;               // purchases per upload

  // Torn PDA keeps each website's storage apart, but its PDA_storage is shared by every page this script runs on
  // (as in Arbitrage). The few things the Gilded Compass page also needs are kept there too.
  const SHARED = ['apikey', 'token', 'me', 'sync', 'btnpos', 'btnpos_phone', 'ckpos', 'ckat', 'itemsat', 'keychk', 'lock', 'payfrom', 'run', 'runpos', 'runpos_phone'];
  const pda = () => (typeof PDA_storage !== 'undefined' && PDA_storage && typeof PDA_storage.get === 'function' ? PDA_storage : null);
  const cache = {};
  async function loadShared() {
    const n = pda(); if (!n) return;
    const got = await Promise.all(SHARED.map(k => Promise.resolve().then(() => n.get(NS + k, null)).catch(() => null))); // all at once
    SHARED.forEach((k, i) => {
      try { const v = got[i]; if (v != null && v !== '') cache[k] = typeof v === 'string' ? JSON.parse(v) : v; }
      catch (e) { /* keep this page's own copy */ }
    });
    for (const k of SHARED) if (!(k in cache)) { const v = sgetLocal(k, null); if (v != null) sset(k, v); } // first run after updating: copy across
    if (noLocalKey() && sgetLocal('apikey', '')) try { setLocal('apikey', '""'); } catch (e) { /* fine */ } // an earlier version's copy on this page goes
  }
  // After the shared key has just worked with Torn, this page's own copy follows it, so the two copies stop drifting apart. (Not
  // at load: the shared copy can be an old, deleted key while this page's copy is the one that works; recoverKey needs it.)
  function matchKeyCopy() {
    if (noLocalKey()) return; // (the Gilded Compass page keeps no copy)
    try { const k = sget('apikey', ''); if (typeof k === 'string' && /^[A-Za-z0-9]{16}$/.test(k) && sgetLocal('apikey', '') !== k) { if (hasGM) GM_setValue(NS + 'apikey', JSON.stringify(k)); else localStorage.setItem(NS + 'apikey', JSON.stringify(k)); } } catch (e) { /* fine */ }
  }
  function sget(k, d) {
    if (k in cache) return cache[k] == null || cache[k] === '' ? d : cache[k];
    return sgetLocal(k, d);
  }
  function sgetLocal(k, d) {
    try {
      const v = hasGM ? GM_getValue(NS + k) : localStorage.getItem(NS + k);
      if (v == null || v === '') return d;
      return typeof v === 'string' ? JSON.parse(v) : v;
    } catch (e) { return d; }
  }
  // On the Gilded Compass page, a key is never saved in this page's own storage: in Torn PDA (or without GM storage) that is the
  // site's localStorage, which the site's own code could read. The key stays in PDA's shared storage (or Tampermonkey's).
  const onSitePage = () => { try { return location.origin === cfg.site(); } catch (e) { return false; } };
  const noLocalKey = () => onSitePage() && (IN_PDA || !!pda() || !hasGM);
  function setLocal(k, s) { if (hasGM) GM_setValue(NS + k, s); else localStorage.setItem(NS + k, s); }
  function sset(k, v) {
    const n = SHARED.includes(k) && pda();
    if (n) {
      cache[k] = v;
      try { Promise.resolve(n.set(NS + k, JSON.stringify(v))).catch(() => {}); } catch (e) { /* ignore */ }
    }
    if (k === 'apikey' && noLocalKey()) { try { setLocal(k, '""'); } catch (e) { /* fine */ } return true; }
    try { setLocal(k, JSON.stringify(v)); return true; }
    catch (e) { console.warn('[GC] save failed', e); return false; }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hideKey = s => String(s).replace(/key=[A-Za-z0-9]+/g, 'key=HIDDEN');

  // GET or POST through Torn PDA, then the userscript manager, then plain fetch.
  function http(method, url, headers, body) {
    return new Promise((resolve, reject) => {
      const pda = method === 'POST' ? (typeof PDA_httpPost === 'function' ? PDA_httpPost : null) : (typeof PDA_httpGet === 'function' ? PDA_httpGet : null);
      if (pda) {
        const p = method === 'POST' ? pda(url, headers || {}, body || '') : pda(url, headers || {});
        // Torn PDA's requests have no time limit of their own (one it drops would wait forever): give up after 45 s
        const t = setTimeout(() => reject(Object.assign(new Error('No reply from the network (timed out)'), { noReply: true })), 45000);
        p.finally(() => clearTimeout(t)).catch(() => {});
        p.then(r => { if (!r) { reject(Object.assign(new Error('No reply from the network (Torn PDA returned nothing)'), { noReply: true })); return; } resolve({ status: r.status || r.statusCode, text: r.responseText }); }).catch(reject);
        return;
      }
      if (typeof GM_xmlhttpRequest === 'function') {
        const fail = what => r => reject(Object.assign(new Error(what + (r && r.error ? ': ' + String(r.error).slice(0, 80) : '')), { noReply: true }));
        GM_xmlhttpRequest({ method, url, headers: headers || {}, data: body, timeout: 60000, onload: r => resolve({ status: r.status, text: r.responseText }),
          onerror: fail('Network error'), ontimeout: fail('No reply from the network (timed out)'), onabort: fail('Request cancelled') });
        return;
      }
      fetch(url, { method, headers, body }).then(async r => resolve({ status: r.status, text: await r.text() })).catch(reject);
    });
  }
  // A request that got no reply is tried again a few times before giving up.
  async function httpRetry(method, url, headers, body) {
    for (let t = 0; ; t++) {
      try { const r = await http(method, url, headers, body); if (r) return r; throw Object.assign(new Error('No reply from the network'), { noReply: true }); }
      catch (e) { if (t < 4 && (e.noReply || /undefined is not an object|network|failed to fetch|connection|timed? ?out|socket|reset|ssl|tls/i.test(String(e && e.message)))) { await sleep(3000 * (t + 1)); continue; } throw e; }
    }
  }

  /* ===================== settings ===================== */
  const SITE = 'https://gilded-compass.mysterydryad.workers.dev'; // the Gilded Compass website
  const cfg = {
    key: () => sget('apikey', '') || (IN_PDA ? PDA_KEY : ''),
    site: () => { // 'site' in storage overrides it for testing only: a local test server, nothing else
      const o = String(sget('site', '') || '').replace(/\/+$/, '');
      return /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(o) ? o : SITE;
    },
    ready: () => !!cfg.key()
  };
  const KEYURL = 'https://www.torn.com/preferences.php#tab=api?step=addNewKey&title=GildedCompass&user=basic,log,bazaar&torn=logtypes,items';
  const KEY_WRONG = 'Torn says your saved key is wrong (it may have been deleted or replaced on Torn). Paste your current key below and tap Save.';

  /* ===================== the site ===================== */
  function siteCall(method, path, body, token) {
    const h = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    return httpRetry(method, cfg.site() + path, h, body == null ? undefined : JSON.stringify(body));
  }
  // Signs in with the Torn key (the site asks Torn who owns it, then forgets it) and keeps the sign-in token here.
  async function signIn(key) {
    const r = await siteCall('POST', '/api/login', { key: key || cfg.key() });
    let j = {}; try { j = JSON.parse(r.text); } catch (e) { /* not json */ }
    if (r.status !== 200 || !j.token) throw Object.assign(new Error('Could not sign in to the site: ' + (j.error || 'HTTP ' + r.status)), { setup: r.status === 401 || r.status === 400 });
    sset('token', j.token); sset('me', { uid: j.uid, name: j.name });
    return j.token;
  }
  async function token() { return sget('token', '') || signIn(); }

  /* ===================== Torn API ===================== */
  // Torn allows 100 calls a minute for everything that uses your key (Torn PDA, other scripts, this one). This script keeps to
  // 60 a minute of its own, and to 30 for 10 minutes after Torn says "too many". Bazaar checks leave the last 5 of those for
  // your log and key checks (`reserve`), so a long check never holds up reading your log.
  // Bazaar checks go at full speed until only the last 10 of the minute's share are left; those are spread out evenly until the
  // oldest call is a minute old and frees its place. So a long check never stands still for most of a minute (it moves on
  // every few seconds instead). They go at once when everything still waiting fits in what's left, or when finishing in the next
  // minute's burst needs them used now (keeping at least 4 spread out): so most checks finish as fast as before, and the few
  // sizes that can't (about 106-110 checks) finish a little later instead of standing still.
  const tornTimes = [];
  let tornSlowUntil = 0, dripAt = 0, checkWait = 0; // checkWait: checks of the batch in progress not yet let through
  const CHECK_RESERVE = 5, DRIP = 10;
  const checksLeft = () => checkWait + (allJob ? allJob.queue.length : 0); // bazaar checks still waiting for their turn
  async function tornSlot(reserve) {
    for (;;) {
      const t = Date.now(), max = (t < tornSlowUntil ? 30 : 60) - (reserve || 0);
      while (tornTimes.length && t - tornTimes[0] >= 60000) tornTimes.shift();
      const n = tornTimes.length;
      let wait = 0;
      if (n >= max) wait = 60000 - (t - tornTimes[n - max]) + 50; // the minute's share is used up
      else if (reserve && n >= max - DRIP && t < dripAt) { // the last few of a check's share: spread out, unless...
        const R = checksLeft(), F = max - n;
        if (!(R <= F || (R > max && R <= F + max && F > 4))) wait = dripAt - t; // ...what's left fits now, or the next burst needs it
      }
      if (wait <= 0) {
        tornTimes.push(t);
        if (reserve && checkWait > 0) checkWait--;
        if (reserve && tornTimes.length >= max - DRIP) dripAt = t + Math.max(0, tornTimes[0] + 60000 - t) / (max - tornTimes.length + 1);
        return;
      }
      await sleep(Math.min(wait, 1000)); // looked at again every second (a call can free its place sooner)
    }
  }
  // Torn's v2 calls get the key in a header ("Authorization: ApiKey ..."), so it isn't in the address, where proxies and app
  // logs can keep it. If Torn ever says "no key" or "wrong key" to that, the call is made again with the key in the address
  // (Torn's older v1 calls, used for other players' bazaars, always take it there), and this page keeps doing that.
  let keyInAddress = false;
  async function apiUrl(url, key, reserve, viaAddress) {
    key = key || cfg.key();
    if (!key) throw new Error('No Torn API key set yet.');
    await tornSlot(reserve);
    const inHeader = !viaAddress && !keyInAddress && url.startsWith('https://api.torn.com/v2/');
    const r = inHeader ? await httpRetry('GET', url, { Authorization: 'ApiKey ' + key })
      : await httpRetry('GET', url + (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(key));
    if (inHeader && r.status === 200) { // "no key" / "wrong key": once more with the key in the address; if that works, keep doing so
      let c = 0; try { c = (JSON.parse(r.text).error || {}).code; } catch (e) { /* read below */ }
      if (c === 1 || c === 2) { const j2 = await apiUrl(url, key, reserve, true); keyInAddress = true; return j2; } // (a wrong key throws)
    }
    if (r.status === 429) tornSlowUntil = Date.now() + 10 * 60000;
    if (r.status === 429 || r.status >= 500) throw Object.assign(new Error('Torn is busy (HTTP ' + r.status + ').'), { rate: true });
    let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('Bad API response (HTTP ' + (r && r.status) + ')'); }
    const er = j && j.error;
    if (er && er.code === 16) throw Object.assign(new Error('This key can\'t read your log (Public and Limited keys can\'t). Tap "Create the key for me", make that key, then paste it here.'), { code: 16 });
    if (er && er.code === 2) throw Object.assign(new Error('Torn rejected the API key as incorrect.'), { code: 2 });
    if (er && er.code === 5) tornSlowUntil = Date.now() + 10 * 60000;
    if (er && er.code === 5) throw Object.assign(new Error('Torn is limiting requests (too many in one minute).'), { rate: true, code: 5 });
    if (er) throw Object.assign(new Error('Torn API: ' + (er.error || er.code) + ' (code ' + er.code + ')'), { code: er.code });
    return j;
  }
  async function api(path, params, key) {
    const qs = Object.entries(params || {}).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    const url = 'https://api.torn.com/v2/' + path + (qs ? '?' + qs : '');
    const used = key || cfg.key();
    try { return await apiUrl(url, used); }
    catch (e) {
      if (e.code !== 2 || key) throw e; // a key typed in the settings box is tested as it is
      const good = await recoverKey(used);
      if (!good) throw Object.assign(new Error(KEY_WRONG), { code: 2 });
      return apiUrl(url, good);
    }
  }
  // Torn said "wrong key". In Torn PDA every open Torn tab (and the Gilded Compass page) keeps its own copy of the key, and one
  // can be out of date, for example after you made a new key. Before asking you to set up again, try the shared copy, this
  // page's copy and Torn PDA's key (and the same key once more, in case Torn had a hiccup); keep whichever works.
  const keyShape = k => /^[A-Za-z0-9]{16}$/.test(String(k || ''));
  let recovering = null;
  function recoverKey(bad) {
    if (recovering) return recovering;
    recovering = (async () => {
      try { await loadShared(); } catch (e) { /* use what this page has */ }
      const pdaKey = IN_PDA ? PDA_KEY : '';
      const tries = [sget('apikey', ''), sgetLocal('apikey', ''), pdaKey].filter(k => keyShape(k) && k !== bad);
      tries.push(bad);
      for (const k of [...new Set(tries)]) {
        if (!keyShape(k)) continue;
        try {
          await apiUrl('https://api.torn.com/v2/user/log?limit=1', k);
          if (k !== bad || sget('apikey', '') !== (k === pdaKey ? '' : k)) sset('apikey', k === pdaKey ? '' : k); // every copy now has the key that works
          state.keyFixedAt = Date.now();
          return k;
        } catch (e) { if (e.rate) return null; }
      }
      return null;
    })();
    recovering.finally(() => { recovering = null; });
    return recovering;
  }
  // Rate limits and busy replies: wait and try again a few times before stopping (progress is saved).
  async function apiPatient(path, params) {
    for (let t = 0; ; t++) {
      try { return await api(path, params); }
      catch (e) { if (e.rate && t < 3) { await sleep(15000); continue; } throw e; }
    }
  }

  /* ===================== parsing (pure, tested in test.js) ===================== */
  function normalizeLog(log) {
    if (Array.isArray(log)) return log;
    return Object.entries(log || {}).map(([id, e]) => Object.assign({ id }, e));
  }
  function logTypeList(j) {
    const t = j && (j.logtypes || j);
    return Array.isArray(t) ? t : Object.entries(t || {}).map(([id, title]) => ({ id: Number(id), title: typeof title === 'string' ? title : title && title.title }));
  }
  const isBazaarBuy = title => /^bazaar buy/i.test(String(title || '').trim());
  // Torn already filters by log type; this double-checks each entry is a "Bazaar buy" one.
  function isFromBazaar(e, ids) {
    const d = (e && e.details) || {};
    const type = Number(d.id != null ? d.id : e && e.log);
    const title = d.title || (e && e.title);
    if (title) return isBazaarBuy(title);
    return type ? ids.map(Number).includes(type) : true;
  }
  // One log entry -> compact purchase { id, ts, s: seller, it: [[itemId, qty]], ce: cost_each, ct: cost_total }, or null.
  function parseBuy(e) {
    const d = (e && e.data) || {};
    const seller = Number(d.seller != null ? d.seller : d.user != null ? d.user : d.seller_id);
    const list = Array.isArray(d.items) ? d.items : d.item != null ? [{ id: d.item, qty: d.quantity }] : [];
    const it = list.map(i => [Number(i.id), Number(i.qty != null ? i.qty : i.quantity != null ? i.quantity : 1)]).filter(i => i[0] > 0 && i[1] > 0);
    if (!(seller > 0) || !it.length || !e.timestamp) return null;
    const num = v => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
    return { id: String(e.id), ts: Number(e.timestamp), s: seller, it, ce: num(d.cost_each), ct: num(d.cost_total) };
  }

  /* ===================== state ===================== */
  // pending: purchases read from the log but not yet accepted by the site. resume: a half-done log read.
  function loadState() {
    return Object.assign({ pending: {}, lastSync: 0, resume: null, logIds: null, sent: 0, badCount: 0,
      rawSamples: [], badSamples: [], lastError: null, lastRun: 0, syncedAt: 0 }, sget('state', null) || {});
  }
  let state = loadState();
  const save = () => sset('state', state);
  // The small part another page (the Gilded Compass page in PDA) needs to carry on where this one stopped.
  const shareSync = () => sset('sync', { lastSync: state.lastSync, oldest: state.oldest, logIds: state.logIds, sent: state.sent, syncedAt: state.syncedAt });
  function mergeShared() {
    const sh = sget('sync', null); if (!sh) return;
    if (!state.resume && (sh.lastSync || 0) > (state.lastSync || 0)) state.lastSync = sh.lastSync;
    if (!(state.logIds && state.logIds.length) && sh.logIds) state.logIds = sh.logIds;
    if (!state.resume && sh.oldest != null && (state.oldest == null || sh.oldest < state.oldest)) state.oldest = sh.oldest;
    state.sent = Math.max(state.sent || 0, sh.sent || 0);
    state.syncedAt = Math.max(state.syncedAt || 0, sh.syncedAt || 0);
  }

  async function ensureLogIds() {
    if (state.logIds && state.logIds.length) return state.logIds;
    const list = logTypeList(await apiPatient('torn/logtypes'));
    state.logTypesSeen = list.filter(t => isBazaarBuy(t.title));
    state.logIds = state.logTypesSeen.map(t => Number(t.id)).filter(Boolean);
    if (!state.logIds.length) throw new Error('Could not find the "Bazaar buy" log types in Torn\'s list.');
    save();
    return state.logIds;
  }
  /* ===================== sync: log -> site ===================== */
  // Reads one stretch of your log, newest first, from `toStart` (null = now) back to `from` (0 = the very beginning).
  // kind 'new' = entries since the last sync; 'older' = an older stretch inside the 60 days not read yet (e.g. after an earlier, shorter range).
  // Progress is saved every page, so a stopped read carries on next time.
  // onChunk: called whenever 1,000 purchases are waiting, so the site fills in while a long read is still going.
  async function readRange(from, toStart, kind, onChunk) {
    const ids = await ensureLogIds();
    const r = state.resume && (state.resume.kind || 'new') === kind ? state.resume : null;
    if (r) from = r.from;
    let to = r ? r.to : toStart, newest = r ? r.newest : (kind === 'new' ? state.lastSync || 0 : 0), added = r ? r.added || 0 : 0, seen = (r && r.seen) || {};
    const sellers = new Set();
    for (;;) {
      const params = { log: ids.join(','), limit: 100, sort: 'desc' };
      if (from) params.from = from;
      if (to) params.to = to;
      const arr = normalizeLog((await apiPatient('user/log', params)).log);
      let fresh = 0, oldest = Infinity;
      arr.forEach(e => {
        if (!isFromBazaar(e, ids)) return; // bazaar purchases only
        const ts = Number(e.timestamp);
        if (ts > newest) newest = ts;
        if (ts && ts < oldest) oldest = ts;
        const id = String(e.id);
        if (state.pending[id] || seen[id]) return;
        fresh++;
        if (state.rawSamples.length < 3) state.rawSamples.push(e);
        const b = parseBuy(e);
        if (b) { state.pending[id] = b; added++; sellers.add(b.s); }
        else { state.badCount++; if (state.badSamples.length < 5) state.badSamples.push(e); }
      });
      if (arr.length < 100 || !fresh || oldest === Infinity) break;
      // ids at the page edge can repeat on the next page: remember them so they are not counted twice
      seen = {}; arr.forEach(e => { if (Number(e.timestamp) === oldest) seen[String(e.id)] = 1; });
      to = oldest;
      state.resume = { kind, from, to, newest, seen, added };
      save();
      setStatus(`Reading your log… ${added.toLocaleString('en-US')} purchases found so far`);
      if (onChunk && Object.keys(state.pending).length >= CHUNK) await onChunk();
      await sleep(PAUSE);
    }
    state.resume = null;
    save();
    return { added, sellers: [...sellers], newest, from };
  }
  // final = 'first' at the end of your very first full sync: the site then ranks your top sellers once
  // (otherwise it does that at most every 6 hours, to save its daily database allowance).
  async function sendToSite(final) {
    const ids = Object.keys(state.pending);
    if (!ids.length && final !== 'first') return;
    for (let i = 0; i < Math.max(ids.length, 1); i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const body = { buys: chunk.map(id => state.pending[id]) };
      if (final === 'first' && i + CHUNK >= ids.length) body.final = 'first';
      let r = await siteCall('POST', '/api/purchases', body, await token());
      if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/purchases', body, await signIn()); }
      if (r.status !== 200) {
        let msg = ''; try { msg = JSON.parse(r.text).error || ''; } catch (e) { msg = String(r.text || '').slice(0, 120); }
        throw new Error('The site answered HTTP ' + r.status + (msg ? ': ' + msg : ''));
      }
      chunk.forEach(id => delete state.pending[id]);
      state.sent += chunk.length;
      save();
    }
  }

  async function reportSynced(upto) {
    try { await siteCall('POST', '/api/synced', { upto }, await token()); } catch (e) { /* next sync tells it again */ }
  }
  // What the site knows about you: { purchases, settings: { lookback }, syncedTo } (null if it could not say).
  async function siteMe() {
    let r = await siteCall('GET', '/api/me', null, await token());
    if (r.status === 401) { sset('token', ''); r = await siteCall('GET', '/api/me', null, await signIn()); }
    try { const j = JSON.parse(r.text); return r.status === 200 ? j : null; } catch (e) { return null; }
  }
  let running = false;
  // Reads new log entries (and any older stretch of the last 60 days not read yet) and sends them.
  // Returns { added, sellers } (or { busy } / { error }).
  async function run(why) {
    if (running) return { busy: true };
    if (!cfg.ready()) return { error: 'Set up the 🧭 userscript on Torn first.' };
    running = true;
    try { await loadShared(); } catch (e) { /* fine without */ }
    // Another of your pages (a Torn tab, or the Gilded Compass page) is reading your log right now. In the background: leave it
    // to that page. A tap or Check now waits for it to finish (up to 30 s) and carries on from where it got to, so the same
    // purchases are never read and sent twice.
    const syncing = () => Date.now() - (sget('lock', 0) || 0) < 3 * 60000;
    if (syncing()) {
      if (why !== 'tap') { running = false; return { busy: true }; }
      for (let i = 0; i < 30 && syncing(); i++) { await sleep(1000); try { await loadShared(); } catch (e) { /* fine */ } }
    }
    sset('lock', Date.now()); setBtn('busy');
    try {
      mergeShared(); // carry on from where another page (e.g. the Gilded Compass page in PDA) got to
      const site = await siteMe();
      const days = Number(site && site.settings && site.settings.lookback) || HISTORY_DAYS;
      const start = Math.floor(Date.now() / 1000) - days * 86400; // how far back to look (the site keeps 60 days, 3 months with premium)
      // The range grew again (premium back after it ended): the site may have dropped what was read back then, so read the extra stretch again
      // (the site skips any purchase it already has).
      if (state.lookback && days > state.lookback && state.oldest != null) state.oldest = Math.max(state.oldest, Math.floor(Date.now() / 1000) - state.lookback * 86400);
      state.lookback = days;
      if (state.lastSync && state.oldest == null) state.oldest = 0; // earlier versions always read everything
      // Self-repair: if the site holds none of your purchases (for example after "Delete my data"), read the log again.
      if (state.lastSync && !state.resume && !Object.keys(state.pending).length && site && site.purchases === 0) { state.lastSync = 0; state.oldest = null; save(); }
      // Another of your devices already read and sent your log up to here: start from there (nothing is read or sent twice).
      if (site && site.purchases && site.syncedTo > (state.lastSync || 0) && !state.resume) {
        state.lastSync = site.syncedTo;
        if (state.oldest == null) state.oldest = start; // that device read your history range
      }
      let added = 0, sellers = [];
      const firstSync = !state.lastSync;
      const take = x => { added += x.added; sellers = sellers.concat(x.sellers); };
      if (state.resume && state.resume.kind === 'older') { const x = await readRange(start, null, 'older', sendToSite); take(x); state.oldest = x.from; }
      if (!state.lastSync) { // first read: back to the start of your history range
        const x = await readRange(start, null, 'new', sendToSite); take(x);
        if (x.newest) state.lastSync = x.newest;
        state.oldest = start;
      } else {
        const x = await readRange(state.lastSync + 1, null, 'new', sendToSite); take(x);
        if (x.newest > state.lastSync) state.lastSync = x.newest;
        if (state.oldest != null && start < state.oldest) { // range widened on the site: read the older stretch too
          const y = await readRange(start, state.oldest - 1, 'older', sendToSite); take(y);
          state.oldest = start;
        }
      }
      if (Object.keys(state.pending).length || (firstSync && added)) await sendToSite(firstSync && added ? 'first' : false);
      state.lastError = null; state.needsSetup = false; state.syncedAt = Date.now(); save(); shareSync(); setStatus(''); matchKeyCopy();
      // everything up to here is read and sent: your other devices can start from here
      if (state.lastSync > ((site && site.syncedTo) || 0) && !state.resume && !Object.keys(state.pending).length) reportSynced(state.lastSync);
      itemsIfDue();
      if (site && site.owner) checkPayments(site); // (the site owner's account only)
      if (added) sellersCache = null; // new sellers: fetch the list again before the next checks
      setBtn('ok', added ? `Sent ${added} new purchase${added === 1 ? '' : 's'}` : 'Up to date');
      return { added, sellers: [...new Set(sellers)] };
    } catch (e) {
      state.lastError = hideKey(e.message || e); state.lastErrorAt = Date.now();
      if (e.setup || e.code === 2 || e.code === 16) state.needsSetup = true;
      setBtn('err', state.lastError);
      return { error: state.lastError };
    } finally {
      state.lastRun = Date.now(); save(); sset('lock', 0); running = false;
    }
  }
  // For "Copy debug sample" on the Gilded Compass page (never contains a key).
  function debugSample() {
    return { version: VERSION, inPDA: IN_PDA, usingPdaKey: IN_PDA && !sget('apikey', ''), signedIn: !!sget('token', ''), logTypes: state.logTypesSeen || null,
      keyLooksRight: keyShape(cfg.key()), keyCopiesMatch: noLocalKey() ? !sgetLocal('apikey', '') : sget('apikey', '') === sgetLocal('apikey', ''), keyInAddress, keyFixedAt: state.keyFixedAt || null, lastErrorAt: state.lastErrorAt || null,
      logIds: state.logIds, sent: state.sent, pending: Object.keys(state.pending).length, unreadable: state.badCount, lastSync: state.lastSync,
      oldest: state.oldest, resume: state.resume ? Object.assign({}, state.resume, { seen: undefined }) : null, lastError: state.lastError,
      lastCheckAt: state.lastCheckAt || null, lastCheckError: state.lastCheckError || null, keyMissing: keyMissing(),
      noBazaarReplies: state.bazSamples || [], suspectBatch: state.suspect || null, usingV1Bazaar: bazVia === 'v1',
      rawSamples: state.rawSamples, badSamples: state.badSamples, parsedSample: state.rawSamples.map(parseBuy), // a few raw purchase log entries (no key)
      note: 'Contains a few of your raw purchase log entries and some sellers\' bazaar replies, never your key.' };
  }

  /* ===================== what your key may do ===================== */
  // Everything the script needs from your key ("Create the key for me" ticks exactly these).
  const NEEDS = [['user', 'basic'], ['user', 'log'], ['user', 'bazaar'], ['torn', 'logtypes'], ['torn', 'items']];
  const keyTag = k => { let h = 2166136261; for (const c of String(k || '')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
  // The last check of a key, shared by every page: { tag (a short hash of the key, never the key), at, missing: ['user bazaar', ...] }.
  function keyRecord(key) { const r = sget('keychk', null); return r && r.tag === keyTag(key || cfg.key()) && Array.isArray(r.missing) ? r : null; }
  const keyMissing = key => { const r = keyRecord(key); return r ? r.missing : null; }; // null = not checked yet
  function setMissing(item, on) {
    const r = keyRecord() || { tag: keyTag(cfg.key()), missing: [] };
    if (on === r.missing.includes(item)) return;
    sset('keychk', { tag: r.tag, at: Date.now(), missing: on ? r.missing.concat(item) : r.missing.filter(x => x !== item) });
    showKeyErr();
  }
  // "Your Torn key is missing bazaar under User and items under Torn. …"
  function missingText(m, here) {
    const part = sec => m.filter(x => x.startsWith(sec + ' ')).map(x => x.slice(sec.length + 1));
    const parts = [];
    if (part('user').length) parts.push(part('user').join(', ') + ' under User');
    if (part('torn').length) parts.push(part('torn').join(', ') + ' under Torn');
    return `Your Torn key is missing ${parts.join(' and ')}. Tap "Create the key for me", create that key on Torn, then paste it `
      + (here ? 'here and tap Save.' : 'in the 🧭 settings on Torn (tap or hold the 🧭 button) and tap Save.');
  }
  // Checks a key for everything in NEEDS. Returns { missing: [...], known } (known = false: Torn could not say right now).
  // Throws for a wrong key (Torn code 2).
  async function checkKey(key) {
    key = key || cfg.key();
    let missing = null;
    try {
      const j = await apiUrl('https://api.torn.com/v2/key/info', key);
      const i = (j && (j.info || j)) || {}, acc = i.access || {}, sel = i.selections || {};
      const type = String(acc.type || ''), level = Number(acc.level) || 0;
      if (/custom/i.test(type)) missing = NEEDS.filter(([sec, n]) => !(Array.isArray(sel[sec]) && sel[sec].map(String).includes(n))).map(x => x.join(' '));
      else if (/full/i.test(type) || level >= 4) missing = [];
      else if (type || level) missing = ['user log']; // Public, Minimal and Limited keys can't read your log
    } catch (e) { if (e.code === 2) throw e; }
    if (missing === null) { // Torn's key/info did not answer: try the parts that are quick to try
      missing = [];
      for (const [path, item] of [['user/log?limit=1', 'user log'], ['user/basic', 'user basic'], ['user/1/bazaar', 'user bazaar'], ['torn/logtypes', 'torn logtypes']]) {
        try { await apiUrl('https://api.torn.com/v2/' + path, key); }
        catch (e) { if (e.code === 2) throw e; if (e.code === 16) missing.push(item); else if (!e.code || e.rate) return { missing, known: false }; }
      }
    }
    sset('keychk', { tag: keyTag(key), at: Date.now(), missing });
    showKeyErr();
    return { missing, known: true };
  }
  function showKeyErr() {
    const de = typeof document !== 'undefined' && document.documentElement;
    const m = keyMissing();
    if (de && de.hasAttribute('data-gc-userscript')) de.setAttribute('data-gc-keyerr', m && m.length ? missingText(m, false) : '');
  }

  /* ===================== bazaar checks with your own key ===================== */
  // Same reading of Torn's replies as the site used to do (src/logic.mjs).
  function parseBazaar(j) {
    if (!j || typeof j !== 'object') return null;
    const pick = (o, ks) => { for (const k of ks) if (o && o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };
    let open = pick(j, ['bazaar_is_open', 'is_open']), exists = pick(j, ['bazaar_exists', 'exists']);
    if (open === undefined && j.bazaar && typeof j.bazaar === 'object' && !Array.isArray(j.bazaar)) {
      open = pick(j.bazaar, ['bazaar_is_open', 'is_open']); exists = pick(j.bazaar, ['bazaar_exists', 'exists']);
    }
    if (open === undefined) return null;
    return { is_open: open ? 1 : 0, has_bazaar: exists === undefined ? 1 : (exists ? 1 : 0) }; // no "exists" field: don't guess "none"
  }
  function parseName(j) { const p = (j && (j.profile || j)) || {}; return typeof p.name === 'string' && p.name ? p.name : null; }
  const CHECK_PAUSE = 1500; // ms between background checks
  let sellersCache = null;  // your sellers and top 100, from the site
  async function mySellers() {
    if (sellersCache && Date.now() - sellersCache.at < 30 * 60000) return sellersCache;
    let r = await siteCall('GET', '/api/sellers', null, await token());
    if (r.status === 401) { sset('token', ''); r = await siteCall('GET', '/api/sellers', null, await signIn()); }
    let j = {}; try { j = JSON.parse(r.text); } catch (e) { /* none */ }
    sellersCache = { at: Date.now(), sellers: Array.isArray(j.sellers) ? j.sellers : [], tops: Array.isArray(j.tops) ? j.tops : [] };
    return sellersCache;
  }
  // The next few sellers to check, in turn: mostly your top 100, plus the rest of your sellers.
  async function nextToCheck(n) {
    const { sellers, tops } = await mySellers();
    if (!sellers.length) return [];
    const pos = sget('ckpos', { t: 0, a: 0 });
    const pick = (list, from, k) => { const out = []; for (let i = 0; i < Math.min(k, list.length); i++) out.push(list[(from + i) % list.length]); return out; };
    const a = pick(tops, pos.t || 0, tops.length ? Math.ceil(n * 0.6) : 0), b = pick(sellers, pos.a || 0, n - a.length);
    sset('ckpos', { t: ((pos.t || 0) + a.length) % Math.max(1, tops.length), a: ((pos.a || 0) + b.length) % Math.max(1, sellers.length) });
    return [...new Set(a.concat(b))];
  }
  // Another player's bazaar and name in ONE call: Torn's v1 user/{id}?selections=basic,bazaar (Torn counts a call once, however
  // many selections it asks for). v1 is what answers for other players' bazaars (v2 says error 7 for them). If v1 answers
  // something this script can't read, or "wrong key" (v2 tries your other key copies), Torn's v2 call is tried once.
  let bazVia = 'v1';
  async function tornOther(id, sels, read) {
    try { const j = await apiUrl(`https://api.torn.com/user/${id}?selections=${sels}`, null, CHECK_RESERVE); if (read(j)) { bazVia = 'v1'; return j; } }
    catch (e) { if (e.code === 6 || e.code === 7 || e.code === 16 || e.rate) throw e; }
    bazVia = 'v2';
    return api(`user/${id}/${sels.split(',').pop()}`);
  }
  // What Torn said for the last few sellers read as "no bazaar" or "no such player" (for the debug sample; never your key).
  function keepSample(id, code, j) {
    state.bazSamples = (state.bazSamples || []).slice(-4).concat({ id, code, at: Date.now(), reply: j ? hideKey(JSON.stringify(j)).slice(0, 300) : null });
  }
  async function postChecks(body) {
    let r = await siteCall('POST', '/api/bazaar', body, await token());
    if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/bazaar', body, await signIn()); }
    let j = {}; try { j = JSON.parse(r.text); } catch (e) { /* not json */ }
    if (r.status !== 200) throw new Error(j.error || 'The site answered HTTP ' + r.status);
    return j;
  }
  let checking = false, hurry = false;
  // Runs fn for each id: fast = 6 on the go at once (the limiter keeps the pace), otherwise one every 1.5 s, stopping early
  // when a Check now is waiting. An error thrown by fn stops the rest.
  async function paced(ids, fn, fast) {
    if (fast) { // 6 calls on the go at once: as soon as one answers the next starts (the limiter keeps the pace)
      let next = 0, err = null;
      const worker = async () => { while (!err && next < ids.length) { const id = ids[next++]; try { await fn(id); } catch (e) { if (!err) err = e; } } };
      await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
      if (err) throw err;
      return;
    }
    for (const id of ids) { if (hurry) return; await fn(id); await sleep(CHECK_PAUSE); }
  }
  // Checks these sellers' bazaars with your key and sends the results, then looks up the names the site doesn't have yet.
  // `posted(results)` (optional) hears the bazaar answers as soon as the site has them, before the names are looked up.
  // `live(result)` (optional) hears each plain open/closed answer the moment Torn gives it, so its card can update at once
  // ("no bazaar", "private" and "no such player" wait for the batch: a batch full of them is not believed).
  async function checkBazaars(ids, fast, posted, live) {
    if (checking && fast) { hurry = true; for (let i = 0; checking && i < 150; i++) await sleep(200); }
    if (checking) return { busy: true };
    hurry = false;
    if (!cfg.ready()) return { error: 'Set up the 🧭 userscript on Torn first.' };
    if (!ids.length) return { checked: 0, changed: 0 };
    checking = true;
    const results = [], names = [], tried = new Set();
    let error = null, changed = 0, kind = null; // kind: 'rate' (Torn said slow down), 'key' (the key can't), 'other'
    const tornError = e => {
      if (e.code === 16) { setMissing('user bazaar', true); return Object.assign(new Error(missingText(['user bazaar'], false)), { stop: true }); }
      if (e.rate) return Object.assign(new Error('Torn says your key is busy right now; carrying on in a minute.'), { rate: true });
      if (e.code === 2) state.needsSetup = true;
      return e;
    };
    checkWait = ids.length;
    try {
      await paced(ids, async id => {
        tried.add(id);
        try {
          const j = await tornOther(id, 'basic,bazaar', parseBazaar), b = parseBazaar(j), nm = parseName(j);
          if (b) results.push([id, b.is_open, b.has_bazaar, 0]);
          if (b && b.has_bazaar && live) try { live([id, b.is_open, 1, 0]); } catch (e) { /* fine */ }
          if (nm) names.push([id, nm, 0]); // the name came in the same call
          if (!b || !b.has_bazaar) keepSample(id, null, j);
        } catch (e) {
          if (e.code === 6) { results.push([id, 0, 0, 1]); keepSample(id, 6, null); } // Torn: "Incorrect ID" (no such player)
          else if (e.code === 7) { results.push([id, 0, 1, 2]); keepSample(id, 7, null); } // Torn: this player's bazaar is private
          else if (e.code || e.rate) throw tornError(e);
        }
      }, fast);
      checkWait = 0;
      // A batch where most sellers suddenly have "no bazaar" (or no account) is not believable (Torn having a bad moment, or a
      // key problem): those answers are not recorded, so nobody's list empties. Open/closed answers in it still count.
      const odd = results.filter(r => !r[2] || r[3] === 1); // (a private bazaar is a real answer, not an odd one)
      if (results.length >= 8 && odd.length * 2 > results.length) {
        state.suspect = { at: Date.now(), of: results.length, odd: odd.length };
        for (let i = results.length - 1; i >= 0; i--) if (!results[i][2] || results[i][3] === 1) results.splice(i, 1);
      }
      // The same for "private": a few players keep their bazaar private, but most of a batch at once means Torn (or the key) is
      // refusing, not that everyone went private.
      const priv = results.filter(r => r[3] === 2);
      if (results.length >= 8 && priv.length * 2 > results.length) {
        state.suspect = { at: Date.now(), of: results.length, private: priv.length };
        for (let i = results.length - 1; i >= 0; i--) if (results[i][3] === 2) results.splice(i, 1);
      }
      if (ids.length >= 4 && !results.length && !hurry) {
        const last = (state.bazSamples || []).slice(-1)[0] || {};
        throw Object.assign(new Error(`Torn gave no usable answer for these bazaars${last.code ? ' (error ' + last.code + ')' : ''}. Try Check now later; if it keeps happening, send the debug sample from ⚙.`), { code: last.code || 99 });
      }
    } catch (e) { error = hideKey(e.message || e); kind = e.rate ? 'rate' : e.stop || e.code === 2 ? 'key' : 'other'; }
    try {
      if (results.length) {
        if (!error && (keyMissing() || []).includes('user bazaar')) setMissing('user bazaar', false); // it can after all
        matchKeyCopy(); // Torn just answered with the shared key: this page's own copy follows it
        const j = await postChecks({ results, names: names.slice(0, 100), p: 2 }); // p: 2 = this version's reading of Torn's answers
        changed += j.changed || 0;
        const de0 = typeof document !== 'undefined' && document.documentElement; // the seals show now, names follow
        if (de0 && de0.hasAttribute('data-gc-userscript')) de0.setAttribute('data-gc-checkedat', String(Date.now()));
        if (posted) try { posted(results); } catch (e) { /* fine */ }
        // names the check didn't bring (Torn answers a private bazaar with an error, so its name doesn't come with it) are looked
        // up on their own, a few per round, and go to the site 8 at a time.
        const need = error ? [] : (j.needName || []).slice(0, fast ? 25 : 10);
        for (let i = 0; i < need.length && !error && !hurry; i += 8) {
          const got = [];
          await paced(need.slice(i, i + 8), async id => {
            try { const nm = parseName(await tornOther(id, 'basic', parseName)); if (nm) got.push([id, nm, 0]); }
            catch (e) { if (e.code === 6) got.push([id, '(not found)', 1]); else if (e.code === 7) { /* not "no such player": try again later */ } else if (e.code || e.rate) throw tornError(e); }
          }, fast).catch(e => { error = hideKey(e.message || e); kind = e.rate ? 'rate' : e.stop || e.code === 2 ? 'key' : 'other'; });
          if (!got.length) continue;
          names.push(...got);
          changed += (await postChecks({ names: got })).changed || 0;
          if (posted) try { posted([]); } catch (e) { /* the page fetches the new names */ }
        }
      }
    } catch (e) { error = error || hideKey(e.message || e); }
    checking = false; checkWait = 0;
    state.lastCheckAt = Date.now(); state.lastCheckError = error; save(); sset('ckat', state.lastCheckAt);
    const de = typeof document !== 'undefined' && document.documentElement;
    if (de && de.hasAttribute('data-gc-userscript')) de.setAttribute('data-gc-checkedat', String(state.lastCheckAt));
    showKeyErr();
    return { checked: results.length, named: names.length, changed, error, kind, results, tried: [...tried] }; // results: [id, open, has bazaar, gone] as seen just now
  }
  // Check all: the sellers the page asks for, in its order, 25 at a time. The first `fast` of them go as fast as the limiter
  // allows (the page asks this for everything you see), the rest one every 1.5 s (the quiet re-check of hidden sellers). Before
  // each batch the site is
  // asked which of them any player checked in the last `within` seconds: those answers are used instead (the first check counts
  // for everyone). Each batch goes to the site and to the page as soon as it is done. A new request goes first (Check now), or
  // last with `later`. When Torn says to slow down it waits a minute and carries on (5 times at most).
  let allJob = null;
  function checkAll(ids, fast, within, later) {
    ids = [...new Set((ids || []).map(Number).filter(x => x > 0))];
    within = Math.max(0, Number(within) || 0);
    const nFast = Math.max(0, Number(fast) || 0);
    if (allJob) { // already checking
      const these = new Set(ids), queued = new Set(allJob.queue), rest = allJob.queue.filter(x => !these.has(x));
      allJob.queue = later ? rest.concat(ids) : ids.concat(rest);
      ids.forEach(x => allJob.within.set(x, within));
      // the first `fast` are checked fast (even if they were waiting as slow ones); a slow one already waiting as fast stays fast
      ids.forEach((x, i) => { if (i < nFast) allJob.slow.delete(x); else if (!queued.has(x)) allJob.slow.add(x); });
      if (!later) hurry = true; // a slow batch in progress stops early
      allJob.total = allJob.done + new Set(allJob.queue.filter(x => !allJob.doneIds.has(x))).size;
      if (allJob.tell) allJob.tell([]); // the page shows the new total straight away
      return;
    }
    allJob = { queue: ids, within: new Map(ids.map(x => [x, within])), slow: new Set(ids.slice(nFast)), done: 0, total: ids.length, changed: 0, shared: 0,
      waits: 0, fails: 0, tries: new Map(), doneIds: new Set() };
    runAll();
  }
  // One device checks at a time for your account (your phone and your computer both open would double the calls on the same
  // Torn account): this open page's random id, and the claim it takes on the site before each batch (it lasts 2.5 minutes).
  const DEV = (Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 24);
  async function takeLock(release) {
    try {
      const body = { dev: DEV, release: !!release };
      let r = await siteCall('POST', '/api/lock', body, await token());
      if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/lock', body, await signIn()); }
      const j = JSON.parse(r.text);
      return r.status === 200 ? j : { mine: true }; // the site could not say: go ahead rather than wait forever
    } catch (e) { return { mine: true }; }
  }
  // Which of these did any player check recently enough? -> [[id, open, has bazaar, gone, checked at (site seconds)], ...]
  async function recentChecks(ids, within) {
    if (!ids.some(x => within.get(x) > 0)) return [];
    try {
      let r = await siteCall('POST', '/api/fresh', { ids }, await token());
      if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/fresh', { ids }, await signIn()); }
      const j = JSON.parse(r.text);
      if (r.status !== 200 || !Array.isArray(j.rows)) return [];
      return j.rows.filter(x => j.now - x[4] <= (within.get(x[0]) || 0)).map(x => [x[0], x[1] ? 1 : 0, x[2] ? 1 : 0, x[3] === 2 ? 2 : x[3] ? 1 : 0, x[4]]);
    } catch (e) { return []; } // just check them
  }
  async function runAll() {
    const job = allJob, de = document.documentElement;
    const count = list => { (list || []).forEach(x => job.doneIds.add(Number(x[0]))); job.done = job.doneIds.size; // each seller once
      job.total = job.done + new Set(job.queue.filter(x => !job.doneIds.has(x))).size; };
    const tell = (part, finished, error, waiting, other, partial) => {
      de.setAttribute('data-gc-check-part', JSON.stringify({ results: part || [], done: job.done, total: job.total, changed: job.changed,
        shared: job.shared, finished: !!finished, error: error || null, waiting: !!waiting, other: !!other, partial: !!partial }));
      document.dispatchEvent(new Event('gc:checkpart'));
    };
    // answers straight from Torn, gathered for 0.3 s and shown on the page (partial: the page doesn't refresh from the site
    // for these); the batch's full answer follows once the site has it
    let liveBuf = [], liveT = null;
    const live = r => {
      liveBuf.push(r);
      if (!liveT) liveT = setTimeout(() => { liveT = null; const b = liveBuf; liveBuf = []; count(b); tell(b, false, null, false, false, true); }, 300);
    };
    const liveStop = () => { clearTimeout(liveT); liveT = null; liveBuf = []; };
    job.tell = tell;
    let error = null;
    while (job.queue.length) {
      // fast ones first, always (25 a batch); slow ones (the quiet re-check of hidden sellers) when none are left, 10 a batch
      const fast = job.queue.some(x => !job.slow.has(x));
      let chunk = job.queue.filter(x => job.slow.has(x) !== fast).slice(0, fast ? 25 : 10);
      // the claim and "which did another player check lately" asked at the same time (one wait for the site, not two)
      const [lock, seen] = await Promise.all([takeLock(), recentChecks(chunk, job.within)]);
      if (!lock.mine) {
        // another of your devices (or tabs) is checking right now: use its results as they come, and call Torn for nothing
        const seen = await recentChecks(job.queue.slice(0, 100), job.within);
        if (seen.length) { const s1 = new Set(seen.map(x => x[0])); job.queue = job.queue.filter(x => !s1.has(x)); job.shared += seen.length; count(seen); }
        tell(seen, false, null, false, true);
        if (job.queue.length) await sleep(10000);
        continue;
      }
      const taken = new Set(chunk); job.queue = job.queue.filter(x => !taken.has(x)); // (Check now may have reordered the queue meanwhile)
      if (seen.length) { // another player checked these lately: use their answer
        const s1 = new Set(seen.map(x => x[0]));
        chunk = chunk.filter(x => !s1.has(x));
        job.shared += seen.length; count(seen);
        tell(seen);
      }
      if (!chunk.length) continue;
      const r = await checkBazaars(chunk, fast, res => { liveStop(); count(res); tell(res); }, live); // seals show before the names are looked up
      liveStop();
      if (r.busy) { job.queue = chunk.concat(job.queue); await sleep(2000); continue; }
      const got = new Set((r.results || []).map(x => x[0]));
      count(r.results); job.changed += r.changed || 0;
      if (r.error) {
        const left = chunk.filter(x => !got.has(x));
        if (r.kind === 'rate' && job.waits < 5) {
          job.waits++; job.queue = left.concat(job.queue); count([]);
          tell(r.results, false, null, true); await sleep(60000);
          tell([]); // carrying on: the page drops the waiting note straight away
          continue;
        }
        if (r.kind === 'other' && ++job.fails < 3) { job.queue = job.queue.concat(left); tell(r.results); await sleep(5000); continue; }
        error = r.kind === 'rate' ? 'Torn kept asking to slow down; press Check now later to finish.' : r.error;
        tell(r.results); break;
      }
      job.fails = 0;
      // sellers a batch didn't get to (it stopped early for Check now) go back in line; one whose answer had an unknown shape is
      // tried once more, at the end
      const tried = new Set(r.tried || chunk);
      const notTried = chunk.filter(x => !got.has(x) && !tried.has(x));
      const odd = chunk.filter(x => !got.has(x) && tried.has(x) && (job.tries.get(x) || 0) < 1);
      odd.forEach(x => job.tries.set(x, (job.tries.get(x) || 0) + 1));
      job.queue = job.queue.concat(notTried, odd);
      count([]);
      tell(r.results);
    }
    allJob = null;
    takeLock(true); // done: your other devices can check now
    tell([], true, error);
  }
  // Premium payments, on the site owner's account only (the site says so in /api/me): the owner's "Item receive" log (Torn log
  // type 4103) since premium launched is read and sent to the site, which adds premium to whoever sent a Xanax (each log entry
  // counts once). Nothing is read on anyone else's account.
  let paying = false;
  async function checkPayments(site) {
    if (paying) return;
    paying = true;
    const from = Math.max(Number(site.premiumLaunch) || 0, Number(sget('payfrom', 0)) || 0);
    const send = async body => {
      let r = await siteCall('POST', '/api/admin/payments', body, await token());
      if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/admin/payments', body, await signIn()); }
      return r;
    };
    try {
      if (!from) return;
      if (!state.payType) { // Torn's id for "Item receive" log entries (4103), looked up once
        const t = logTypeList(await apiPatient('torn/logtypes')).find(x => /^item receive$/i.test(String(x.title || '').trim()));
        state.payType = Number(t && t.id) || 4103; save();
      }
      const entries = [];
      let to = null, newest = from;
      for (let page = 0; page < 10; page++) {
        const params = { log: state.payType, limit: 100, sort: 'desc', from };
        if (to) params.to = to;
        const arr = normalizeLog((await apiPatient('user/log', params)).log);
        for (const e of arr) {
          const d = e.data || {}, ts = Number(e.timestamp) || 0;
          if (e.details && e.details.id && Number(e.details.id) !== state.payType) continue; // only "Item receive"
          if (ts > newest) newest = ts;
          entries.push({ id: String(e.id), ts, sender: Number(d.sender || d.from) || null, anonymous: !!d.anonymous,
            items: (Array.isArray(d.items) ? d.items : []).map(it => [Number(it && it.id), Number(it && (it.qty != null ? it.qty : it.quantity)) || 0]),
            // the message sent with it (only a Xanax with "Gilded Compass" in it counts; the site doesn't keep it)
            message: Object.values(d).filter(v => typeof v === 'string').join(' ').slice(0, 300) });
        }
        if (arr.length < 100) break;
        to = Math.min(...arr.map(e => Number(e.timestamp) || Infinity)); // the next, older page (an entry at the edge counts once)
      }
      const r = await send({ entries });
      if (r.status === 200) sset('payfrom', newest);
    } catch (e) {
      try { await send({ entries: [], error: hideKey(e.message || e) }); } catch (e2) { /* told next time */ }
    } finally { paying = false; }
  }
  // Torn's item list (names and types for the filters), weekly, for your page. Skipped if your key can't read it.
  async function itemsIfDue() {
    const WEEK = 7 * 86400000;
    if (Date.now() - (sget('itemsat', 0) || 0) < WEEK) return;
    sset('itemsat', Date.now() - WEEK + 6 * 3600000); // while this runs, and if it fails: try again in 6 hours
    try {
      const j = await api('torn/items');
      const list = Array.isArray(j.items) ? j.items : Object.entries(j.items || {}).map(([id, v]) => Object.assign({ id }, v));
      const items = {};
      list.forEach(i => { if (i && i.id && i.name) items[i.id] = [String(i.name).slice(0, 79), String(i.type || 'Unknown').slice(0, 39), i.sub_type || null]; });
      if (Object.keys(items).length >= 100) {
        let r = await siteCall('POST', '/api/items', { items }, await token());
        if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/items', { items }, await signIn()); }
        if (r.status === 200) sset('itemsat', Date.now()); // the site has it: next week
      }
    } catch (e) { /* the site keeps the list it has; tried again in 6 hours (a key that can't read items: a week) */
      if (e && e.code === 16) sset('itemsat', Date.now());
    }
  }

  /* ===================== UI: the 🧭 button and a one-time setup card ===================== */
  /* ===================== bazaar runs (premium) ===================== */
  // The Gilded Compass page starts a run (its ▶ Run box): the sellers to go through, in order, with what the page knows of each
  // (rank on your list, top item types, your note, pinned). On Torn a bar then shows the run: its name, "4 of 23", how long
  // you've been going and a progress line; the seller (rank, name, item icons, open/closed at the last check); your note with
  // quick 📌 Pin / ✎ Note; and ◀ back, Skip and Next bazaar ▶. ☰ List shows the whole run to jump to anyone. On a computer it
  // is one row, and the keys ← (back), S (skip) and → (next) work too. Drag ⠿ (or the run name) to move the bar up or down;
  // it stays there on this device.
  // Next marks this seller visited and goes to the next one whose bazaar is open; Skip goes on without marking. Each tap (or key)
  // is one page load, and nothing ever moves by itself. While you look at a bazaar, the bar checks the next sellers with your key
  // (one Torn call each, within the usual limits, at most 12 in a row) until it finds an open one, looks again at that one about
  // every minute, and once more when you tap Next if that look is over 30 seconds old. A seller the page saw closed in the last
  // 10 minutes is skipped without a call. Every 2 minutes it also looks at up to 3 sellers that were closed (and your regulars
  // that aren't in the run): one that opened is offered ("… just opened · Go there next" / "Add to run"), still for you to tap.
  // Open/closed answers go to the site like any other check. A pin from the bar is saved on the site at once; a note stays on
  // this device, and the Gilded Compass page takes it (and the pin) the next time it is open. The run is kept in this script's
  // shared storage (so Torn PDA's pages and the site page see it) and ends by itself after 12 hours unused, or when premium ends.
  const RUN_IDLE = 12 * 3600000, RUN_MAX = 300, RUN_LOOK = 12;
  const RUN_OPEN_FOR = 60000, RUN_TAP_FRESH = 30000, RUN_WATCH_EVERY = 120000, RUN_WATCH_AGE = 240000;
  const runUrl = id => 'https://www.torn.com/bazaar.php?userId=' + id + '#/';
  const cleanInfo = v => (v && typeof v === 'object' ? { r: Number(v.r) > 0 ? Math.floor(Number(v.r)) : 0, // what the page knows: rank,
    t: Array.isArray(v.t) ? v.t.filter(x => Array.isArray(x)).slice(0, 2).map(x => [String(x[0] || '').slice(0, 8), Number(x[1]) || 0, String(x[2] || '').slice(0, 40)]) : [], // top item types [icon, how many, type]
    n: typeof v.n === 'string' ? v.n.slice(0, 200) : '', p: v.p ? 1 : 0 } : null); // your note, pinned
  function cleanRun(r) {
    if (!r || typeof r !== 'object' || !Array.isArray(r.ids)) return null;
    const ids = [...new Set(r.ids.map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, RUN_MAX);
    if (!ids.length) return null;
    const watch = Array.isArray(r.watch) ? [...new Set(r.watch.map(Number).filter(x => Number.isInteger(x) && x > 0 && !ids.includes(x)))].slice(0, 20) : []; // regulars not in the run
    const all = ids.concat(watch), when = v => (Number(v) > 0 ? Number(v) : null);
    const obj = (o, f) => { const out = {}; if (o && typeof o === 'object') for (const id of all) if (o[id] != null) { const v = f(o[id]); if (v != null) out[id] = v; } return out; };
    return { v: 2, key: String(r.key || Date.now().toString(36)).slice(0, 40), title: String(r.title || 'Bazaar run').slice(0, 80), ids, watch,
      names: obj(r.names, v => (typeof v === 'string' && v ? v.slice(0, 40) : null)),
      info: obj(r.info, cleanInfo),
      known: obj(r.known, v => (Array.isArray(v) && Number(v[1]) > 0 ? [v[0] ? 1 : 0, Number(v[1])] : null)), // [open, when (ms)] as the page saw it
      seen: obj(r.seen, when), skip: obj(r.skip, when), // visited (Next) / skipped during this run (ms)
      chk: obj(r.chk, v => (Array.isArray(v) && [1, 0, -1, 2].includes(v[0]) ? [v[0], Number(v[1]) || 0] : null)), // the bar's checks: [1 open, 0 closed, -1 none, 2 private; when]
      edits: obj(r.edits, v => (v && typeof v === 'object' && Number(v.at) > 0 ? Object.assign({ at: Number(v.at) }, 'n' in v ? { n: typeof v.n === 'string' ? v.n.slice(0, 200) : '' } : {}, 'p' in v ? { p: v.p ? 1 : 0 } : {}) : null)), // pins and notes changed on the bar, for the page
      offered: obj(r.offered, when), offer: all.includes(Number(r.offer)) ? Number(r.offer) : 0, ofj: r.ofj ? 1 : 0, // the "just opened" offer
      trail: Array.isArray(r.trail) ? r.trail.map(Number).filter(x => ids.includes(x)).slice(-RUN_MAX) : [], // where you went, in order (for ◀)
      pos: Math.max(-1, Math.min(ids.length - 1, Number.isInteger(r.pos) ? r.pos : -1)), // where you are (-1: not at any of them yet)
      at: Number(r.at) || Date.now(), last: Number(r.last) || Date.now(), until: Number(r.until) || 0 };
  }
  const runLive = r => Date.now() - r.last < RUN_IDLE && (!r.until || r.until * 1000 > Date.now());
  function getRun() {
    const r = cleanRun(sget('run', null));
    if (!r && sget('run', null)) sset('run', null);
    if (r && !runLive(r)) { sset('run', null); return null; }
    return r;
  }
  const putRun = r => sset('run', r);
  // Changes the stored run, if it is still the same run (it may have ended or been replaced meanwhile). Returns it, or null.
  function runSave(key, f) { const now = getRun(); if (!now || now.key !== key) return null; f(now); putRun(now); return now; }
  // In Torn PDA the shared copy may have changed on another page since this one loaded: read it again.
  async function freshRun() {
    const n = pda(); if (!n) return;
    try { const v = await n.get(NS + 'run', null); cache.run = v == null || v === '' ? null : typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { /* keep what's here */ }
  }
  // What a seller is for the run: 'open', 'closed', 'gone' (no bazaar, no such player), 'private', or '' (not known lately).
  // "Open" is believed for a minute (bazaars close: the bar looks again), the rest for 3 minutes.
  function runState(r, id) {
    const c = r.chk[id], k = r.known[id], now = Date.now();
    if (c && now - c[1] < (c[0] === 1 ? RUN_OPEN_FOR : 3 * 60000)) return c[0] === 1 ? 'open' : c[0] === 0 ? 'closed' : c[0] === 2 ? 'private' : 'gone';
    if (k && !k[0] && now - k[1] < 10 * 60000) return 'closed'; // the page saw it closed in the last 10 minutes
    return '';
  }
  // The last answer about a seller, however old (what the bar shows).
  function runLastState(r, id) {
    const c = r.chk[id], k = r.known[id];
    if (c && (!k || c[1] >= k[1])) return c[0] === 1 ? 'open' : c[0] === 0 ? 'closed' : c[0] === 2 ? 'private' : 'gone';
    return k ? (k[0] ? 'open' : 'closed') : '';
  }
  // The next seller after position `from`: not visited or skipped in this run, and not known to be closed (or gone). After the
  // last one it goes round to any passed earlier (the run may have started at the first seller known to be open).
  function runNext(r, from) {
    const n = r.ids.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + k + n) % n; if (i === from) continue;
      const id = r.ids[i]; if (r.seen[id] || r.skip[id]) continue;
      const s = runState(r, id); if (s === 'closed' || s === 'gone') continue;
      return { i, id, state: s };
    }
    return null;
  }
  // The seller whose bazaar this Torn page shows (bazaar.php?userId=…), or 0.
  function runHere() {
    if (!/\/bazaar\.php$/i.test(location.pathname)) return 0;
    const id = Number(new URLSearchParams(location.search).get('userId'));
    return Number.isInteger(id) && id > 0 ? id : 0;
  }
  // One seller's bazaar with your key: { s: 1 open, 0 closed, -1 no bazaar / no such player, 2 private, nm }, or null when Torn
  // is busy or the key can't. Open/closed answers and names are collected for the site.
  async function runCheck(id, got, names) {
    try {
      const j = await tornOther(id, 'basic,bazaar', parseBazaar), b = parseBazaar(j), nm = parseName(j);
      if (!b) return null;
      if (b.has_bazaar) got.push([id, b.is_open, 1, 0]);
      if (nm) names.push([id, nm, 0]);
      return { s: !b.has_bazaar ? -1 : b.is_open ? 1 : 0, nm };
    } catch (e) {
      if (e.code === 6) return { s: -1 };
      if (e.code === 7) return { s: 2 };
      return null;
    }
  }
  const runPost = (got, names) => { if ((got.length || names.length) && cfg.ready()) postChecks({ results: got, names, p: 2 }).catch(() => { /* fine */ }); };
  // Checks the next sellers (in run order) until one is open: Next then goes there. (One at a time: a second ask waits for the
  // one in progress.)
  let runLooking = false, runLookP = null;
  function runLookAhead() {
    if (!runLookP) runLookP = runLookOnce().finally(() => { runLookP = null; });
    return runLookP;
  }
  async function runLookOnce() {
    if (runLooking || !cfg.ready() || state.needsSetup) return;
    runLooking = true; renderRunBar();
    const got = [], names = [];
    try {
      for (let n = 0; n < RUN_LOOK; n++) {
        const r = getRun(); if (!r) break;
        const nx = runNext(r, r.pos);
        if (!nx || nx.state) break; // open (or private: only a visit can tell), or nobody left
        const c = await runCheck(nx.id, got, names); if (!c) break; // Torn busy or the key can't: Next goes there unchecked
        if (!runSave(r.key, x => { x.chk[nx.id] = [c.s, Date.now()]; if (c.nm) x.names[nx.id] = c.nm.slice(0, 40); })) break;
        renderRunBar();
      }
    } catch (e) { /* the bar still works without */ }
    runLooking = false;
    renderRunBar();
    runPost(got, names);
  }
  // Every 2 minutes while the run is in use: up to 3 sellers that were closed (or your regulars not in the run), the ones looked
  // at longest ago, by the bar or the page (each at most every 4 minutes). One that is open now is offered; nothing more until
  // you answer it.
  let runWatchAt = 0;
  async function runWatch() {
    if (Date.now() - runWatchAt < RUN_WATCH_EVERY || runLooking || !cfg.ready() || state.needsSetup) return;
    runWatchAt = Date.now();
    const r = getRun(); if (!r || r.offer) return;
    const t = Date.now(), at = id => Math.max((r.chk[id] || [0, 0])[1], (r.known[id] || [0, 0])[1]); // looked at last (by the bar or the page)
    const cands = r.ids.filter(id => !r.seen[id] && !r.skip[id] && runLastState(r, id) === 'closed').concat(r.watch)
      .filter(id => !r.offered[id] && t - at(id) > RUN_WATCH_AGE).sort((a, b) => at(a) - at(b)).slice(0, 3);
    const got = [], names = [];
    for (const id of cands) {
      const was = runLastState(r, id);
      const c = await runCheck(id, got, names); if (!c) break;
      const now = runSave(r.key, x => {
        x.chk[id] = [c.s, Date.now()]; if (c.nm) x.names[id] = c.nm.slice(0, 40);
        if (c.s === 1 && !x.offer) { x.offer = id; x.ofj = was === 'closed' ? 1 : 0; x.offered[id] = Date.now(); }
      });
      if (!now || c.s === 1) break;
    }
    renderRunBar();
    runPost(got, names);
  }
  // Next / Skip (tap or key): this seller is marked visited (Next) or skipped, then the tap goes to the next open seller. If the
  // last look at that one is over 30 seconds old it is checked once more first; if it closed meanwhile, the next open one is
  // looked for and the tap goes there instead (Torn slow: after 10 s it goes with what is known). One tap = one page load.
  let runGoing = false;
  async function runGo(mode) {
    if (runGoing) return;
    runGoing = true; renderRunBar();
    try {
      await freshRun();
      let r = getRun(); if (!r) return;
      const here = runHere();
      if (here && r.ids.includes(here)) {
        r = runSave(r.key, x => { if (mode === 'skip') { x.skip[here] = Date.now(); delete x.seen[here]; } else { x.seen[here] = Date.now(); delete x.skip[here]; } x.last = Date.now(); }) || r;
      }
      const nx = runNext(r, r.pos); if (!nx) return;
      const c = r.chk[nx.id], age = c ? Date.now() - c[1] : Infinity;
      if (!(c && (c[0] === 1 ? age < RUN_TAP_FRESH : age < 3 * 60000))) {
        if (c) runSave(r.key, x => { delete x.chk[nx.id]; }); // look again
        await Promise.race([runLookAhead(), sleep(10000)]);
      }
      r = getRun(); const go = r && runNext(r, r.pos);
      if (go) { location.href = runUrl(go.id); return; }
    } finally { runGoing = false; renderRunBar(); }
  }
  // ◀: back to the seller you were at before this one.
  function runBack() {
    const r = getRun(); if (!r) return;
    const here = runHere(), t = r.trail.slice();
    if (t.length && t[t.length - 1] === here) t.pop();
    const prev = t[t.length - 1]; if (!prev) return;
    runSave(r.key, x => { x.trail = t; });
    location.href = runUrl(prev);
  }
  // 📌 / ✎ on the bar: a pin is saved on the site at once (with your sign-in); a note's text stays on this device (the site only
  // learns that the seller has one) and the Gilded Compass page takes both the next time it is open.
  async function keepOnSite(items) {
    let r = await siteCall('POST', '/api/keep', { items }, await token());
    if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/keep', { items }, await signIn()); }
    if (r.status !== 200) throw new Error('the site answered HTTP ' + r.status);
  }
  let runMsgText = '', runMsgT = null;
  function runMsg(t) { runMsgText = t; clearTimeout(runMsgT); runMsgT = setTimeout(() => { runMsgText = ''; renderRunBar(); }, 6000); renderRunBar(); }
  const blankInfo = () => ({ r: 0, t: [], n: '', p: 0 });
  async function runPin(id) {
    const r = getRun(); if (!r) return;
    const p = (r.info[id] || {}).p ? 0 : 1;
    const set = v => runSave(r.key, x => { x.info[id] = Object.assign(blankInfo(), x.info[id], { p: v }); x.edits[id] = Object.assign({}, x.edits[id], { p: v, at: Date.now() }); });
    set(p); renderRunBar();
    try { await keepOnSite([[id, p, null]]); runMsg(p ? '📌 Pinned: always on your list, shown first' : 'Unpinned'); }
    catch (e) { set(p ? 0 : 1); runMsg('Could not save the pin: ' + hideKey(e.message || e)); }
  }
  let runEditing = 0, runListOpen = false, runArm = 0;
  function runNoteSave(id, text) {
    const r = getRun(); runEditing = 0; if (!r) return;
    const v = String(text || '').trim().slice(0, 200), had = !!(r.info[id] || {}).n;
    runSave(r.key, x => { x.info[id] = Object.assign(blankInfo(), x.info[id], { n: v }); x.edits[id] = Object.assign({}, x.edits[id], { n: v, at: Date.now() }); });
    renderRunBar();
    if (had !== !!v) keepOnSite([[id, null, v ? 1 : 0]]).catch(e => runMsg('Saved here, but the site could not be told: ' + hideKey(e.message || e)));
  }
  const RUN_TIME = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
  const RUN_ST = { open: ['open', 'OPEN'], closed: ['closed', 'CLOSED'], private: ['priv', 'PRIVATE'], gone: ['closed', 'NO BAZAAR'] };
  let runHtml = '';
  function renderRunBar() {
    if (onSitePage() || !document.body) return;
    const r = getRun();
    let bar = document.getElementById('gc-run');
    if (!r) { if (bar) { document.body.style.paddingBottom = bar.dataset.pb || ''; bar.remove(); } runHtml = ''; return; }
    const wide = window.innerWidth >= 700, n = r.ids.length;
    const here = runHere(), cur = here && r.ids.includes(here) ? here : 0;
    const nx = runNext(r, r.pos), subj = cur || (nx && nx.id) || 0;
    const name = id => esc(r.names[id] || 'Player ' + id), info = id => r.info[id] || blankInfo();
    const done = r.ids.filter(id => r.seen[id] || r.skip[id]).length, pct = Math.round(100 * done / n);
    const st = subj ? RUN_ST[runLastState(r, subj)] : null;
    const icons = id => info(id).t.map(([e, c, ty]) => `<span title="${esc(ty)}">${esc(e)} ${Number(c).toLocaleString('en-US')}</span>`).join(' ');
    const who = subj ? `<span class="gc-r-who">${cur ? '' : '<span class="gc-r-up">Up next</span>'}${info(subj).r ? `<span class="gc-r-rank">#${info(subj).r}</span>` : ''}<span class="gc-r-nm">${name(subj)}</span><span class="gc-r-ic">${icons(subj)}</span>${st ? `<span class="gc-r-st gc-r-${st[0]}">● ${st[1]}</span>` : ''}</span>` : '';
    const arm = runArm > Date.now();
    const tools = `<button class="gc-r-sm" type="button" data-gcrun="list" aria-expanded="${runListOpen}">☰${wide ? '' : ' List'}</button><button class="gc-r-sm${arm ? ' gc-r-arm' : ''}" type="button" data-gcrun="end" title="End this run" aria-label="End this run">${arm ? 'End?' : '✕'}</button>`;
    const grip = `<button class="gc-r-grip" type="button" data-gcrun="grip" title="Drag to move the bar" aria-label="Move the bar: drag it up or down, or use the up and down arrow keys">⠿</button>`;
    const title = `🧭 <b>${esc(r.title)}</b> · ${Math.max(0, r.pos + 1)} of ${n}${wide ? '' : ' · ' + RUN_TIME(Date.now() - r.at)}`;
    let note = '';
    if (cur && runEditing === cur) note = `<span class="gc-r-note"><input class="gc-r-in" maxlength="200" placeholder="e.g. restocks Sundays" aria-label="Your note on ${name(cur)}"><button class="gc-r-sm" type="button" data-gcrun="notesave">Save</button><button class="gc-r-sm" type="button" data-gcrun="notecancel">Cancel</button></span>`;
    else if (cur) note = `<span class="gc-r-note">${info(cur).n ? `<span class="gc-r-nt" title="${esc(info(cur).n)}">✎ ${esc(info(cur).n)}</span>` : ''}<button class="gc-r-sm" type="button" data-gcrun="pin" aria-pressed="${!!info(cur).p}">${info(cur).p ? '📌 Pinned' : '📌 Pin'}</button><button class="gc-r-sm" type="button" data-gcrun="note">✎ Note</button></span>`;
    const back = r.trail.filter(id => id !== here).length ? `<a class="gc-r-b gc-r-back" href="${runUrl(r.trail.filter(id => id !== here).pop())}" data-gcrun="back" title="Back to the seller before (←)" aria-label="Back">◀</a>` : '';
    const skip = cur && nx ? `<button class="gc-r-b" type="button" data-gcrun="skip" title="Go on without marking this seller visited (S)">Skip</button>` : '';
    const next = nx ? `<a class="gc-r-next" href="${runUrl(nx.id)}" data-gcrun="next" title="Next: ${name(nx.id)} (→)">${runGoing ? 'Checking…' : 'Next bazaar ▶'}</a>`
      : `<a class="gc-r-next gc-r-done" href="${esc(siteUrl())}" target="_blank" rel="noopener">Run done ✓ my list</a>`;
    const offer = r.offer ? `<div class="gc-r-offer"><span>${esc((info(r.offer).t[0] || ['🟢'])[0])} <b>${name(r.offer)}</b> ${r.ofj ? 'just opened' : 'is open'}</span><span><button class="gc-r-add" type="button" data-gcrun="add">${r.ids.includes(r.offer) ? 'Go there next' : 'Add to run'}</button><button class="gc-r-sm" type="button" data-gcrun="nooffer" aria-label="Not now">✕</button></span></div>` : '';
    const list = runListOpen ? `<div class="gc-r-list" role="list">${r.ids.map((id, i) => {
      const s = r.seen[id] ? '✓ visited' : r.skip[id] ? 'skipped' : ({ open: 'open', closed: 'closed', private: 'private', gone: 'no bazaar' })[runLastState(r, id)] || '';
      return `<a class="gc-r-li${id === cur ? ' gc-r-cur' : ''}" role="listitem" href="${runUrl(id)}"><span class="gc-r-i">${i + 1}</span><b>${name(id)}</b><span class="gc-r-ic">${icons(id)}</span><i>${s}</i></a>`; }).join('')}</div>` : '';
    const msg = runMsgText ? `<div class="gc-r-msg">${esc(runMsgText)}</div>` : '';
    const prog = `<div class="gc-r-prog" title="${done} of ${n} done"><i style="width:${pct}%"></i></div>`;
    const card = wide
      ? `<div class="gc-r-card gc-r-wide">${grip}<span class="gc-r-ttl">${title}</span>${who}${note}<span class="gc-r-gap"></span>${back}${skip}${next}<span class="gc-r-keys" title="Keys: ← back, S skip, → next">← S →</span>${tools}${prog}</div>`
      : `<div class="gc-r-card"><div class="gc-r-top">${grip}<span class="gc-r-ttl">${title}</span><span class="gc-r-tools">${tools}</span></div>${prog}${who}${note}<div class="gc-r-btns">${back}${skip}${next}</div></div>`;
    const html = offer + list + msg + card;
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'gc-run'; bar.setAttribute('role', 'navigation'); bar.setAttribute('aria-label', 'Gilded Compass bazaar run');
      bar.dataset.pb = document.body.style.paddingBottom || '';
      bar.addEventListener('click', onRunBar);
      bar.addEventListener('pointerdown', runDragStart);
      bar.addEventListener('keydown', ev => {
        if (ev.target.classList.contains('gc-r-grip') && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) { ev.preventDefault(); ev.stopPropagation(); return runNudge(ev.key === 'ArrowUp' ? -24 : 24); }
        if (!ev.target.classList.contains('gc-r-in')) return; if (ev.key === 'Enter') { ev.preventDefault(); runNoteSave(runEditing, ev.target.value); } else if (ev.key === 'Escape') { runEditing = 0; runHtml = ''; renderRunBar(); } ev.stopPropagation(); });
      document.body.appendChild(bar); runHtml = '';
    }
    if (html === runHtml) return;
    if (runDragging(bar)) { runRedraw = true; return; } // not while it is dragged: redrawn when let go (a redraw under the finger loses the drag on iPhones)
    const inp = bar.querySelector('.gc-r-in'), typed = inp ? inp.value : null, typing = inp && document.activeElement === inp;
    bar.innerHTML = html; runHtml = html;
    const ni = bar.querySelector('.gc-r-in');
    if (ni) { ni.value = typed != null ? typed : info(cur).n; if (typing || typed == null) ni.focus(); }
    placeRunBar(bar);
  }
  // Where the bar sits on this device (phone and computer apart): { e: 'b', px } = that far above the bottom of the screen, or
  // { e: 't', px } = that far below the top (moved to the upper half: the list and the heads-up then open below it). Nothing
  // saved = its usual place at the bottom. Moved by dragging ⠿ or the run name (or ⠿ and the up/down arrow keys). Kept in the
  // shared storage like the 🧭 button's place, and on the bar itself (data-pos), so a redraw never puts it back.
  const runPosKey = () => (window.innerWidth < 700 ? 'runpos_phone' : 'runpos');
  let runDrag = null, runDragEnd = 0, runRedraw = false;
  function runPosNow(bar) {
    if (bar.dataset.posKey !== runPosKey()) { bar.dataset.posKey = runPosKey(); bar.dataset.pos = JSON.stringify(sget(runPosKey(), null) || null); }
    try { return JSON.parse(bar.dataset.pos || 'null'); } catch (e) { return null; }
  }
  function setRunPos(bar, pos) { bar.dataset.posKey = runPosKey(); bar.dataset.pos = JSON.stringify(pos || null); sset(runPosKey(), pos || null); }
  // Being dragged right now (data-drag = when it last moved; a drag that went quiet for 3 s counts as over, so the bar can never
  // stay frozen).
  function runDragging(bar) {
    const t = Number(bar.dataset.drag || 0); if (!t) return false;
    if (Date.now() - t < 3000) return true;
    delete bar.dataset.drag; bar.classList.remove('gc-r-moving'); runDrag = null; return false;
  }
  function placeRunBar(bar, pos) {
    const p = pos !== undefined ? pos : runPosNow(bar), card = bar.querySelector('.gc-r-card');
    const h = window.innerHeight, ch = card ? card.offsetHeight : 80, ok = !!p && (p.e === 't' || p.e === 'b') && Number.isFinite(Number(p.px));
    const px = ok ? Math.min(Math.max(4, h - ch - 4), Math.max(4, Number(p.px))) : 0, top = ok && p.e === 't';
    bar.classList.toggle('gc-r-attop', top);
    bar.style.top = top ? px + 'px' : '';
    bar.style.bottom = ok && !top ? px + 'px' : '';
    if (bar.dataset.drag) return; // (the page isn't changed under the finger; done when let go)
    document.body.style.paddingBottom = top ? (bar.dataset.pb || '') : (bar.offsetHeight + (ok ? px : 8) + 16) + 'px'; // the end of Torn's page can still be scrolled into view
  }
  // The card's top edge -> where to keep it (dragged back down to the bottom: its usual place, null).
  function runPosFor(top, ch) {
    const h = window.innerHeight; top = Math.min(h - ch - 4, Math.max(4, top));
    if (top + ch / 2 < h / 2) return { e: 't', px: Math.round(top) };
    const px = Math.round(h - top - ch); return px <= 16 ? null : { e: 'b', px };
  }
  function runDragStart(ev) {
    const hd = ev.target.closest('.gc-r-grip, .gc-r-ttl');
    if (!hd || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    const bar = ev.currentTarget, card = bar.querySelector('.gc-r-card'); if (!card) return;
    runDrag = { id: ev.pointerId, sy: ev.clientY, top: card.getBoundingClientRect().top, ch: card.offsetHeight, moved: false, pos: undefined, saved: 0 };
    bar.dataset.drag = String(Date.now());
    try { hd.setPointerCapture(ev.pointerId); } catch (e) { /* fine: the moves still come to the page */ }
  }
  function runDragMove(ev) {
    const d = runDrag; if (!d || ev.pointerId !== d.id) return;
    const bar = document.getElementById('gc-run'); if (!bar) return;
    bar.dataset.drag = String(Date.now());
    const dy = ev.clientY - d.sy; if (!d.moved && Math.abs(dy) < 6) return;
    d.moved = true; ev.preventDefault();
    d.pos = runPosFor(d.top + dy, d.ch); bar.classList.add('gc-r-moving'); placeRunBar(bar, d.pos);
    // kept while it moves (and just after it stops), so if the end of the drag is missed it still stays where it was put
    if (Date.now() - d.saved > 250) { d.saved = Date.now(); setRunPos(bar, d.pos); }
    clearTimeout(d.tm); d.tm = setTimeout(() => { if (runDrag === d) setRunPos(bar, d.pos); }, 300);
  }
  function runDragStop(ev) {
    const d = runDrag; if (!d || ev.pointerId !== d.id) return;
    runDrag = null; clearTimeout(d.tm);
    const bar = document.getElementById('gc-run'); if (!bar) return;
    delete bar.dataset.drag; bar.classList.remove('gc-r-moving');
    if (d.moved) { runDragEnd = Date.now(); setRunPos(bar, d.pos); }
    if (runRedraw) { runRedraw = false; runHtml = ''; renderRunBar(); } else placeRunBar(bar);
  }
  function runNudge(dy) {
    const bar = document.getElementById('gc-run'), card = bar && bar.querySelector('.gc-r-card'); if (!card) return;
    setRunPos(bar, runPosFor(card.getBoundingClientRect().top + dy, card.offsetHeight)); placeRunBar(bar);
  }
  // The screen changed size (on phones also when the browser's toolbar shows or hides): redrawn only if the layout changes
  // (phone / computer); otherwise the bar is just kept on screen.
  function runResize() {
    const bar = document.getElementById('gc-run'); if (!bar || runDragging(bar)) return;
    if ((window.innerWidth >= 700) !== !!bar.querySelector('.gc-r-wide')) { runHtml = ''; renderRunBar(); } else placeRunBar(bar);
  }
  function onRunBar(ev) {
    const b = ev.target.closest('[data-gcrun]'); if (!b) return;
    const act = b.dataset.gcrun, r = getRun();
    if ((act === 'next' || act === 'back') && (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey)) return; // (a new tab: as a link)
    ev.preventDefault();
    const cur = runHere();
    if (act === 'next') return runGo('next');
    if (act === 'skip') return runGo('skip');
    if (act === 'back') return runBack();
    if (act === 'grip') { if (Date.now() - runDragEnd > 300) runMsg('Drag ⠿ or the run name up or down to move the bar. It stays there on this device; drag it back to the bottom for its usual place.'); return; }
    if (act === 'list') { runListOpen = !runListOpen; return renderRunBar(); }
    if (act === 'pin' && cur) return runPin(cur);
    if (act === 'note' && cur) { runEditing = cur; return renderRunBar(); }
    if (act === 'notesave' && runEditing) { const i = document.querySelector('#gc-run .gc-r-in'); return runNoteSave(runEditing, i ? i.value : ''); }
    if (act === 'notecancel') { runEditing = 0; return renderRunBar(); }
    if (act === 'nooffer' && r) { runSave(r.key, x => { x.offer = 0; }); return renderRunBar(); }
    if (act === 'add' && r && r.offer) { // the seller that opened goes next: after the one you are at
      runSave(r.key, x => {
        const id = x.offer, at = x.ids[x.pos]; x.offer = 0;
        x.ids = x.ids.filter(i => i !== id); x.watch = x.watch.filter(i => i !== id); delete x.skip[id]; delete x.seen[id];
        const p = at ? x.ids.indexOf(at) : -1; x.ids.splice(p + 1, 0, id); x.ids = x.ids.slice(0, RUN_MAX); x.pos = p;
      });
      return renderRunBar();
    }
    if (act === 'end') {
      if (runArm > Date.now()) { runArm = 0; sset('run', null); return renderRunBar(); }
      runArm = Date.now() + 4000; renderRunBar(); // a second tap ends it
      setTimeout(renderRunBar, 4100);
    }
  }
  // Keys on a computer: → next, ← back, S skip (not while typing, and not with Ctrl/⌘/Alt).
  function runKey(ev) {
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || !document.getElementById('gc-run')) return;
    const t = ev.target; if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName || ''))) return;
    const k = ev.key;
    if (k !== 'ArrowRight' && k !== 'ArrowLeft' && k !== 's' && k !== 'S') return;
    const r = getRun(); if (!r) return;
    ev.preventDefault();
    if (k === 'ArrowRight') runGo('next'); else if (k === 'ArrowLeft') runBack(); else if (runHere() && r.ids.includes(runHere())) runGo('skip');
  }
  // Every 30 s while the run is in use (a seller of it opened in the last 15 minutes) and Torn is on screen: the seller Next
  // points to is looked at again once "open" is over a minute old, and the closed ones are watched (above).
  async function runTick() {
    if (document.hidden || runLooking || runGoing) return;
    await freshRun(); // (Torn PDA: another tab may have moved the run on)
    const r = getRun(); if (!r || Date.now() - r.last > 15 * 60000) { renderRunBar(); return; }
    const nx = runNext(r, r.pos);
    if (nx && !nx.state) runLookAhead(); else { renderRunBar(); runWatch(); }
  }
  // On each Torn page load: a seller of the run whose bazaar this is becomes where you are, and the run carries on from there.
  let runKeysOn = false;
  function runOnLoad() {
    if (!runKeysOn) {
      runKeysOn = true; document.addEventListener('keydown', runKey); window.addEventListener('resize', runResize);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) freshRun().then(renderRunBar); }); // back to this tab
      window.addEventListener('pointermove', runDragMove, { passive: false }); window.addEventListener('pointerup', runDragStop); window.addEventListener('pointercancel', runDragStop);
      document.addEventListener('lostpointercapture', runDragStop, true); // (the drag ends even if the finger's lift is missed)
    }
    const r = getRun(); if (!r) return;
    const id = runHere(), i = id ? r.ids.indexOf(id) : -1;
    if (i >= 0) runSave(r.key, x => { x.pos = i; x.last = Date.now(); if (x.trail[x.trail.length - 1] !== id) x.trail.push(id); x.trail = x.trail.slice(-RUN_MAX); if (x.offer === id) x.offer = 0; });
    renderRunBar();
    runLookAhead();
  }

  const CSS = `
  #gc-run{position:fixed;z-index:2147483644;left:8px;right:8px;bottom:calc(8px + env(safe-area-inset-bottom,0px));margin:0 auto;max-width:520px;display:flex;flex-direction:column;gap:6px;
    font:13px/1.3 system-ui,-apple-system,Segoe UI,Arial,sans-serif;color:#ece6d6;pointer-events:none}
  #gc-run>*{pointer-events:auto}
  #gc-run *{box-sizing:border-box}
  #gc-run button,#gc-run a{font:inherit;cursor:pointer;text-decoration:none}
  #gc-run .gc-r-card,#gc-run .gc-r-offer,#gc-run .gc-r-list,#gc-run .gc-r-msg{background:#0b1020;border:1px solid #8a7330;border-radius:12px;box-shadow:0 6px 20px rgba(0,0,0,.45)}
  #gc-run .gc-r-card{position:relative;padding:8px 10px 10px;display:flex;flex-direction:column;gap:7px}
  #gc-run .gc-r-top{display:flex;justify-content:space-between;align-items:center;gap:8px}
  #gc-run .gc-r-ttl{color:#9aa3b5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  #gc-run .gc-r-ttl b{color:#d4af37}
  #gc-run .gc-r-top .gc-r-ttl{flex:1 1 auto}
  #gc-run .gc-r-grip{flex:none;border:0;background:none;color:#9aa3b5;font-size:17px;line-height:1;padding:6px 7px;margin:-6px -4px -6px -7px;cursor:grab;touch-action:none}
  #gc-run .gc-r-ttl{cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}
  #gc-run.gc-r-attop{bottom:auto;flex-direction:column-reverse}
  #gc-run.gc-r-moving .gc-r-card{outline:2px solid #d4af37}
  #gc-run.gc-r-moving,#gc-run.gc-r-moving *{cursor:grabbing}
  #gc-run .gc-r-tools{display:flex;gap:6px;flex:none}
  #gc-run .gc-r-prog{height:3px;border-radius:2px;background:#26324f;overflow:hidden}
  #gc-run .gc-r-prog i{display:block;height:100%;background:#d4af37}
  #gc-run .gc-r-who{display:flex;align-items:center;gap:7px;min-width:0;white-space:nowrap}
  #gc-run .gc-r-up{color:#9aa3b5;font-size:11px;text-transform:uppercase;letter-spacing:.04em}
  #gc-run .gc-r-rank{border:1px solid #d4af37;color:#d4af37;border-radius:999px;padding:0 7px;font-weight:700;font-size:12px}
  #gc-run .gc-r-nm{font-weight:700;font-size:15px;overflow:hidden;text-overflow:ellipsis;min-width:0}
  #gc-run .gc-r-ic{font-weight:600;white-space:nowrap}
  #gc-run .gc-r-st{margin-left:auto;font-weight:700;font-size:12px;letter-spacing:.03em;white-space:nowrap}
  #gc-run .gc-r-open{color:#d4af37}
  #gc-run .gc-r-closed{color:#9aa3b5}
  #gc-run .gc-r-priv{color:#b39ddb}
  #gc-run .gc-r-note{display:flex;align-items:center;gap:6px;min-width:0;color:#cfc6ad;font-size:12.5px}
  #gc-run .gc-r-nt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  #gc-run .gc-r-in{flex:1;min-width:0;padding:6px 9px;border-radius:8px;border:1px solid #26324f;background:#111a2e;color:#ece6d6;font:inherit}
  #gc-run .gc-r-sm{border-radius:8px;border:1px solid #26324f;background:#111a2e;color:#ece6d6;padding:4px 9px;font-size:12.5px;white-space:nowrap}
  #gc-run .gc-r-sm.gc-r-arm{border-color:#e0605a;color:#ff8a65}
  #gc-run .gc-r-btns{display:flex;gap:8px}
  #gc-run .gc-r-b{border-radius:10px;border:1px solid #26324f;background:#111a2e;color:#ece6d6;padding:11px 14px;font-weight:600;white-space:nowrap;display:flex;align-items:center}
  #gc-run .gc-r-next{flex:1;display:flex;align-items:center;justify-content:center;border-radius:10px;background:#d4af37;color:#1a1405;font-weight:800;font-size:15px;padding:11px 14px;white-space:nowrap}
  #gc-run .gc-r-done{background:#111a2e;color:#d4af37;border:1px solid #8a7330}
  #gc-run .gc-r-offer{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-color:#d4af37}
  #gc-run .gc-r-offer span{display:flex;gap:6px;align-items:center;min-width:0}
  #gc-run .gc-r-add{border-radius:8px;border:0;background:#d4af37;color:#1a1405;font-weight:700;padding:6px 10px;white-space:nowrap}
  #gc-run .gc-r-list{max-height:45vh;overflow:auto;padding:4px}
  #gc-run .gc-r-li{display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:8px;color:#ece6d6;white-space:nowrap}
  #gc-run .gc-r-li:hover{background:#111a2e}
  #gc-run .gc-r-li.gc-r-cur{background:#1a2440;outline:1px solid #8a7330}
  #gc-run .gc-r-li b{overflow:hidden;text-overflow:ellipsis;min-width:0}
  #gc-run .gc-r-li i{margin-left:auto;font-style:normal;color:#9aa3b5;font-size:12px}
  #gc-run .gc-r-i{color:#9aa3b5;width:24px;text-align:right;font-size:12px;flex:none}
  #gc-run .gc-r-msg{padding:7px 10px}
  #gc-run .gc-r-wide{flex-direction:row;align-items:center;gap:10px;padding:8px 10px 10px}
  #gc-run .gc-r-wide .gc-r-prog{position:absolute;left:10px;right:10px;bottom:3px;height:2px}
  #gc-run .gc-r-wide .gc-r-ttl{flex:none;max-width:240px}
  #gc-run .gc-r-wide .gc-r-who{flex:0 1 auto}
  #gc-run .gc-r-wide .gc-r-st{margin-left:4px}
  #gc-run .gc-r-wide .gc-r-note{flex:0 1 auto}
  #gc-run .gc-r-wide .gc-r-nt{max-width:180px}
  #gc-run .gc-r-gap{flex:1}
  #gc-run .gc-r-keys{color:#9aa3b5;font-size:11px;white-space:nowrap}
  #gc-run .gc-r-wide .gc-r-next{flex:none;padding:9px 16px}
  #gc-run .gc-r-wide .gc-r-b{padding:9px 12px}
  @media (min-width:700px){#gc-run{max-width:1180px}}
  #gc-btn{position:absolute;z-index:2147483645;cursor:pointer;font:700 15px/1 Arial;padding:4px 7px;border-radius:8px;border:1px solid #8a7330;background:#111a2e;color:#d4af37;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
  #gc-btn.drag{cursor:grabbing;opacity:.85;box-shadow:0 0 0 3px rgba(212,175,55,.35)}
  #gc-btn.aside{visibility:hidden;pointer-events:none}
  #gc-btn.busy{animation:gc-p 1.2s ease-in-out infinite}
  #gc-btn.err:after{content:"";position:absolute;top:-3px;right:-3px;width:8px;height:8px;border-radius:50%;background:#e0605a;border:1px solid #111a2e}
  @keyframes gc-p{50%{box-shadow:0 0 0 4px rgba(212,175,55,.35)}}
  #gc-setup{position:fixed;z-index:2147483646;top:56px;right:8px;width:min(400px,calc(100vw - 16px));max-height:calc(100vh - 72px);overflow:auto;box-sizing:border-box;padding:14px;
    background:#0b1020;color:#ece6d6;border:1px solid #8a7330;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.5);font:14px/1.45 system-ui,-apple-system,Segoe UI,Arial,sans-serif}
  #gc-setup[hidden]{display:none!important}
  #gc-setup *{box-sizing:border-box}
  #gc-setup h3{margin:0 0 8px;color:#d4af37;font-size:16px;display:flex;justify-content:space-between;align-items:center}
  #gc-setup label{display:block;margin-top:10px;color:#9aa3b5;font-size:12px}
  #gc-setup input{width:100%;padding:8px;border-radius:8px;border:1px solid #26324f;background:#111a2e;color:#ece6d6;font:inherit;margin-top:3px}
  #gc-setup button,#gc-setup a.gc-a{font:inherit;cursor:pointer;border-radius:8px;border:1px solid #26324f;background:#111a2e;color:#ece6d6;padding:7px 10px;text-decoration:none;display:inline-block;margin-top:8px}
  #gc-setup .gc-gold{background:#d4af37;border-color:#d4af37;color:#1a1405;font-weight:700;width:100%;padding:10px}
  #gc-setup .gc-note{color:#9aa3b5;font-size:12px;margin:8px 0 0}
  #gc-setup .gc-steps{margin:6px 0 0;padding-left:20px;color:#ece6d6;font-size:13px;line-height:1.45}
  #gc-setup .gc-steps li{margin:3px 0}
  #gc-setup .gc-steps b,#gc-setup .gc-prem b{color:#d4af37}
  #gc-setup .gc-prem{border:1px solid #3a3320;border-radius:8px;padding:6px 8px;color:#cfc6ad}
  #gc-setup .gc-err{color:#ff8a65;margin-top:8px}
  #gc-setup .gc-ok{color:#4fd184;margin-top:8px}
  `;
  let msg = { text: '', ok: true };

  function setBtn(kind, title) {
    const b = document.getElementById('gc-btn'); if (!b) return;
    b.classList.toggle('busy', kind === 'busy');
    b.classList.toggle('err', kind === 'err');
    b.title = 'Gilded Compass' + (kind === 'busy' ? ': syncing…' : title ? ': ' + title : '') + '\n(tap: open site · hold: settings)';
  }
  function renderSetup() {
    const p = document.getElementById('gc-setup'); if (!p) return;
    const usingPda = IN_PDA && !sget('apikey', '');
    const me = sget('me', null);
    p.innerHTML = `<h3><span>🧭 Gilded Compass <small style="color:#9aa3b5;font-weight:400">v${VERSION}</small></span><button data-act="close">✕</button></h3>
      <p class="gc-note" style="margin-top:0">Ranks the bazaars you buy from. It reads only your <b>Bazaar buy</b> log, and only you can see your list.</p>
      ${me ? `<p class="gc-note">Signed in as <b style="color:#ece6d6">${esc(me.name || '')}</b> [${esc(me.uid)}]</p>` : usingPda
        ? '<ol class="gc-steps"><li>Tap <b>Save and sign in</b> (it uses Torn PDA\'s key).</li><li>Tap 🧭 again to open your list.</li></ol>'
        : '<ol class="gc-steps"><li>Tap <b>Create the key for me</b>: Torn opens with the right boxes ticked. Create the key and copy it.</li><li>Paste it in the box below and tap <b>Save and sign in</b>.</li><li>Tap 🧭 again to open your list.</li></ol>'}
      ${me ? '' : '<p class="gc-note gc-prem">⭐ New here? <b>Premium is free for your first 2 weeks</b>: 3 months of purchase history, and bazaar runs.</p>'}
      <label>Torn API key (make it with "Create the key for me")<input id="gc-key" type="password" autocomplete="off" placeholder="${usingPda ? 'using Torn PDA\'s key' : sget('apikey', '') ? 'saved (leave empty to keep)' : 'paste the new key'}"></label>
      <a class="gc-a" href="${KEYURL}" target="_blank" rel="noopener">Create the key for me ↗</a>
      ${IN_PDA && !usingPda ? '<button data-act="usepda">Use Torn PDA\'s key</button>' : ''}
      <div id="gc-msg">${msg.text ? `<div class="${msg.ok ? 'gc-ok' : 'gc-err'}">${esc(msg.text)}</div>` : state.lastError ? `<div class="gc-err">Last sync${state.lastErrorAt ? ' (' + esc(new Date(state.lastErrorAt).toLocaleString()) + ')' : ''}: ${esc(state.lastError)}</div>` : ''}</div>
      <button data-act="save" class="gc-gold">Save and sign in</button>
      <p class="gc-note" id="gc-status">${statusText()}</p>
      <p class="gc-note">Removed sellers, debug sample and deleting your data: <b>⚙</b> on your Gilded Compass page.</p>
      <p class="gc-note">Read-only: never acts in the game. Your key stays on this device. It reads your bazaar purchases and checks whether those sellers' bazaars are open (public info, shared with the site). It goes to api.torn.com, and to the Gilded Compass site when you sign in (a sign-in lasts 180 days, or until you sign out) to confirm who you are (not stored there).</p>`;
  }
  function statusText() {
    return (state.sent ? `${state.sent.toLocaleString('en-US')} purchases sent so far` : 'Nothing sent yet')
      + (state.syncedAt ? ', last sync ' + new Date(state.syncedAt).toLocaleString() : '') + '.';
  }
  // Live progress in the settings card (if it is open) and on the 🧭 button's label.
  function setStatus(text) {
    const el = typeof document !== 'undefined' && document.getElementById('gc-status');
    if (el) el.textContent = text || statusText();
    const b = typeof document !== 'undefined' && document.getElementById('gc-btn');
    if (b && text) b.title = 'Gilded Compass: ' + text;
  }
  // Messages update in place, so whatever was typed in the boxes stays.
  function setMsg(text, ok) {
    msg = { text, ok };
    const m = document.getElementById('gc-msg');
    if (m) m.innerHTML = `<div class="${ok ? 'gc-ok' : 'gc-err'}">${esc(text)}</div>`;
  }
  function openSetup() {
    const p = document.getElementById('gc-setup'); if (!p) return;
    msg = { text: '', ok: true }; renderSetup(); p.hidden = false;
  }
  async function onSetup(ev) {
    const el = ev.target.closest('[data-act]'); if (!el) return;
    const act = el.getAttribute('data-act');
    if (act === 'close') { document.getElementById('gc-setup').hidden = true; return; }
    if (act === 'usepda') { sset('apikey', ''); el.remove(); document.getElementById('gc-key').placeholder = 'using Torn PDA\'s key'; return; }
    if (act === 'save') {
      const key = (document.getElementById('gc-key').value || '').trim() || cfg.key();
      if (!key) { setMsg('Paste your Torn API key first.', false); return; }
      // Phones only allow a new tab straight after a tap, so open it now and fill it in once signed in.
      let tab = null;
      if (!IN_PDA) { try { tab = window.open('', '_blank'); if (tab) tab.document.write('<p style="font:16px system-ui;padding:24px;color:#9a7412">Signing you in to Gilded Compass…</p>'); } catch (e) { /* blocked */ } }
      el.disabled = true; el.textContent = 'Checking…';
      try {
        const { missing } = await checkKey(key); // everything the script needs? (Torn's key/info)
        if (missing.length) { // not this key: nothing is saved and the list stays closed
          if (tab && !tab.closed) { try { tab.close(); } catch (x) { /* ignore */ } }
          setMsg(missingText(missing, true), false);
          el.disabled = false; el.textContent = 'Save and sign in';
          return;
        }
        await signIn(key);
        if (key !== (IN_PDA ? PDA_KEY : '')) sset('apikey', key);
        state.needsSetup = false; state.lastError = null; save();
        const me = sget('me', {});
        run('tap'); // starts sending your purchases; your list fills in as they arrive
        if (openSite(tab)) {
          setMsg(`All good${me.name ? ', ' + me.name : ''}. Your list is opening; it fills in while your purchases are sent.`, true);
          setTimeout(() => { const p = document.getElementById('gc-setup'); if (p) p.hidden = true; }, 2500);
        } else showOpenLink(`All good${me.name ? ', ' + me.name : ''}. Your purchases are being sent.`);
      } catch (e) {
        if (tab && !tab.closed) { try { tab.close(); } catch (x) { /* ignore */ } }
        setMsg(hideKey(e.message || e), false);
      }
      el.disabled = false; el.textContent = 'Save and sign in';
      return;
    }
    if (act === 'open') { setTimeout(() => { document.getElementById('gc-setup').hidden = true; }, 300); return; } // the link itself opens the site
  }
  const siteUrl = () => cfg.site() + '/'; // the page gets your sign-in from this script (0.5.15: no longer in the address)
  // Opens the site in a new tab (or in a tab opened earlier, while the tap was still fresh). Returns false if the phone blocked it.
  function openSite(tab) {
    const url = siteUrl();
    if (tab && !tab.closed) { try { tab.location.href = url; tab.opener = null; return true; } catch (e) { /* fall through */ } }
    const w = window.open(url, '_blank');
    if (w) { try { w.opener = null; } catch (e) { /* ignore */ } return true; }
    return false;
  }
  // The 🧭 box opened because of an earlier error: test the key now. If it works, the error was old (or from another tab).
  async function recheckKey() {
    setMsg('Checking your key…', true);
    try {
      try { await api('user/log', { limit: 1 }); } catch (e) { if (e.code !== 16) throw e; } // (also finds the working copy of the key)
      const { missing } = await checkKey();
      if (missing.length) { state.needsSetup = true; save(); setMsg(missingText(missing, true), false); return; }
      state.needsSetup = false; state.lastError = null; save();
      showOpenLink('Your key has everything Gilded Compass needs ✓');
      run('tap');
    } catch (e) {
      state.lastError = hideKey(e.message || e); state.lastErrorAt = Date.now(); save();
      setMsg(state.lastError, false);
    }
  }
  // When a new tab can't be opened automatically, a plain link always works.
  function showOpenLink(text) {
    const p = document.getElementById('gc-setup');
    if (p && p.hidden) openSetup();
    setMsg(text, true);
    const m = document.getElementById('gc-msg');
    if (m) m.insertAdjacentHTML('beforeend', `<a class="gc-a gc-gold" data-act="open" href="${esc(siteUrl())}" target="_blank" rel="noopener" style="text-align:center">Open my list →</a>`);
  }
  function tap() {
    if (!cfg.ready()) { openSetup(); return; }
    const m = keyMissing();
    if (state.needsSetup || !m || m.length) { openSetup(); recheckKey(); return; } // the key must have everything first
    if (!openSite()) {
      if (IN_PDA) showOpenLink('Tap below to open your list.');
      else location.href = siteUrl(); // pop-up blocked: open it here instead
    }
    run('tap');
  }
  // Torn's pop-ups (chat windows, menus, dialogs) come first: while one covers the 🧭 button's spot, the button steps aside.
  // A pop-up is something pinned to the screen (fixed or sticky) that is not a thin full-width bar like Torn's header.
  function isPopup(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const pos = getComputedStyle(n).position;
      if (pos === 'fixed' || pos === 'sticky') {
        const r = n.getBoundingClientRect();
        return r.width < window.innerWidth * 0.95 || r.height > window.innerHeight * 0.3;
      }
    }
    return false;
  }
  function stepAside() {
    const b = document.getElementById('gc-btn');
    if (!b || b.classList.contains('drag')) return;
    const r = b.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.top > window.innerHeight) return;
    let covered = false;
    for (const [x, y] of [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 2, r.top + 2], [r.right - 2, r.bottom - 2]]) {
      const under = document.elementsFromPoint(x, y).find(el => el !== b && !b.contains(el)); // the first thing beneath the button
      if (under && isPopup(under)) { covered = true; break; }
    }
    b.classList.toggle('aside', covered);
  }
  // Phone and computer layouts differ, so each remembers its own spot.
  const posKey = () => (window.innerWidth < 700 ? 'btnpos_phone' : 'btnpos');
  const defaultPos = () => (window.innerWidth < 700 ? { left: 164, top: 4 } : { left: Math.max(8, window.innerWidth - 160), top: 8 }); // phone: next to Arbitrage's 💰
  function placeBtn(b, pos) {
    const de = document.documentElement, w = b.offsetWidth || 36, h = b.offsetHeight || 28;
    b.style.left = Math.min(Math.max(0, pos.left), Math.max(0, de.scrollWidth - w)) + 'px';
    b.style.top = Math.min(Math.max(0, pos.top), Math.max(0, de.scrollHeight - h)) + 'px';
  }
  // Tap opens the site; hold 0.6 s (without moving) for settings; drag to move it anywhere, on phones too.
  function attachPointer(b) {
    let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, down = false, held = false, timer = null;
    b.addEventListener('pointerdown', ev => {
      ev.stopPropagation(); down = true; moved = false; held = false; sx = ev.clientX; sy = ev.clientY;
      const r = b.getBoundingClientRect(); ox = r.left + window.pageXOffset; oy = r.top + window.pageYOffset;
      timer = setTimeout(() => { if (down && !moved) { held = true; openSetup(); } }, 600);
      try { b.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    });
    b.addEventListener('pointermove', ev => {
      if (!down || held) return;
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      if (!moved) { moved = true; clearTimeout(timer); b.classList.add('drag'); }
      ev.preventDefault();
      placeBtn(b, { left: ox + dx, top: oy + dy });
    });
    const end = ev => {
      ev.stopPropagation(); clearTimeout(timer); if (!down) return; down = false;
      b.classList.remove('drag');
      if (moved) { const r = b.getBoundingClientRect(); sset(posKey(), { left: r.left + window.pageXOffset, top: r.top + window.pageYOffset }); }
      else if (!held && ev.type === 'pointerup') tap();
    };
    b.addEventListener('pointerup', end);
    b.addEventListener('pointercancel', end);
    b.addEventListener('contextmenu', ev => ev.preventDefault());
    ['mousedown', 'touchstart', 'click'].forEach(t => b.addEventListener(t, ev => { ev.stopPropagation(); if (t === 'click') ev.preventDefault(); }));
    b.addEventListener('touchmove', ev => { if (down) ev.preventDefault(); }, { passive: false }); // keep the page still while dragging
  }
  function mount() {
    if (!document.body) return;
    if (!document.getElementById('gc-style')) { const s = document.createElement('style'); s.id = 'gc-style'; s.textContent = CSS; document.head.appendChild(s); }
    if (!document.getElementById('gc-setup')) {
      const p = document.createElement('div'); p.id = 'gc-setup'; p.hidden = true;
      p.addEventListener('click', onSetup);
      document.body.appendChild(p);
    }
    if (!document.getElementById('gc-btn')) {
      const b = document.createElement('button'); b.id = 'gc-btn'; b.textContent = '🧭';
      attachPointer(b);
      document.body.appendChild(b);
      placeBtn(b, sget(posKey(), null) || defaultPos());
      window.addEventListener('resize', () => placeBtn(b, sget(posKey(), null) || defaultPos()));
      setBtn(state.lastError ? 'err' : 'ok', state.lastError || '');
    }
    renderRunBar(); // a bazaar run's bar (Torn sometimes rebuilds the page; a run ended on another page goes)
  }
  // On the Gilded Compass page: no button. "Check now" there asks this script to read your log first.
  function initSite() {
    const de = document.documentElement;
    de.setAttribute('data-gc-userscript', VERSION);
    if (state.lastCheckAt) de.setAttribute('data-gc-checkedat', String(state.lastCheckAt));
    showKeyErr();
    // the page asks whether your key has everything it needs before it shows your list. If this key passed in the last 6 hours
    // the answer is given at once (the list opens without waiting for Torn) and Torn is asked again quietly when the last
    // look is over 30 minutes old; a key that lost something is also caught by the bazaar checks themselves.
    document.addEventListener('gc:keycheck', async () => {
      let res;
      const kc = sget('keychk', null), age = kc ? Date.now() - (kc.at || 0) : Infinity;
      if (cfg.ready() && kc && kc.tag === keyTag(cfg.key()) && Array.isArray(kc.missing) && !kc.missing.length && age < 6 * 3600000) {
        res = { missing: [], known: true, cached: true };
        if (age > 30 * 60000) checkKey().catch(() => {});
      } else {
        try { res = cfg.ready() ? await checkKey() : { missing: [], known: false, nokey: true }; } catch (e) { res = { error: hideKey(e.message || e), wrong: e.code === 2 }; }
      }
      if (res.missing && res.missing.length) res.text = missingText(res.missing, false).split('. ')[0] + '.'; // just what is missing
      de.setAttribute('data-gc-keycheck-result', JSON.stringify(res));
      document.dispatchEvent(new Event('gc:keychecked'));
    });
    // names of sellers you removed that the site no longer knows (data-gc-names = ids, up to 50): looked up with Torn's public
    // player info (one call each, 6 at a time, within the per-minute limit) and sent to the site, which keeps them from then on
    document.addEventListener('gc:names', async () => {
      let ids = []; try { ids = JSON.parse(de.getAttribute('data-gc-names') || '[]').map(Number).filter(x => Number.isInteger(x) && x > 0).slice(0, 50); } catch (e) { /* none */ }
      const names = [];
      await paced(ids, async id => {
        try { const nm = parseName(await tornOther(id, 'basic', parseName)); if (nm) names.push([id, nm]); }
        catch (e) { if (e.rate || e.code === 2 || e.code === 16) throw e; } // (an account that's gone: no name, carry on)
      }, true).catch(() => { /* what was found so far still goes */ });
      let saved = false;
      if (names.length && cfg.ready()) try {
        let r = await siteCall('POST', '/api/keep-names', { names }, await token());
        if (r.status === 401) { sset('token', ''); r = await siteCall('POST', '/api/keep-names', { names }, await signIn()); }
        saved = r.status === 200;
      } catch (e) { /* the page still shows them this time */ }
      de.setAttribute('data-gc-names-result', JSON.stringify({ names, saved }));
      document.dispatchEvent(new Event('gc:named'));
    });
    // the page signs in through this script (it holds your key): a fresh sign-in when the page's has expired
    document.addEventListener('gc:signin', async () => {
      let res;
      try {
        if (!cfg.ready()) throw new Error('No Torn key in the 🧭 userscript yet. On Torn, tap 🧭 and paste your key.');
        res = { token: await signIn(), me: sget('me', null) };
      } catch (e) { res = { error: hideKey(e.message || e) }; }
      de.setAttribute('data-gc-signin-result', JSON.stringify(res));
      document.dispatchEvent(new Event('gc:signedin'));
    });
    // the page asks who is signed in on this device (so it can sign itself in)
    document.addEventListener('gc:token', () => { const t = sget('token', ''); if (t) de.setAttribute('data-gc-token', t); de.setAttribute('data-gc-me', JSON.stringify(sget('me', null))); });
    // Check now: the sellers on screen, with your key, straight away
    document.addEventListener('gc:check', async () => {
      let ids = []; try { ids = JSON.parse(de.getAttribute('data-gc-check-ids') || '[]').map(Number).filter(x => x > 0).slice(0, 40); } catch (e) { /* none */ }
      const res = await checkBazaars(ids, true);
      de.setAttribute('data-gc-check-result', JSON.stringify(res || {}));
      document.dispatchEvent(new Event('gc:checked'));
    });
    // the page asks for all of your sellers to be checked: when it opens, and when you press Check now (nothing on a timer)
    document.addEventListener('gc:checkall', () => {
      let req = {}; try { req = JSON.parse(de.getAttribute('data-gc-checkall') || '{}'); } catch (e) { /* none */ }
      if (cfg.ready() && !state.needsSetup) checkAll(Array.isArray(req.ids) ? req.ids : [], Number(req.fast) || 0, Number(req.within) || 0, !!req.later);
      else { de.setAttribute('data-gc-check-part', JSON.stringify({ results: [], done: 0, total: 0, finished: true, error: 'Set up the 🧭 userscript on Torn first.' })); document.dispatchEvent(new Event('gc:checkpart')); }
    });
    document.addEventListener('gc:debug', () => { de.setAttribute('data-gc-debug', hideKey(JSON.stringify(debugSample()))); });
    document.addEventListener('gc:resetpos', () => { sset('btnpos', null); sset('btnpos_phone', null); de.setAttribute('data-gc-resetpos', String(Date.now())); });
    // bazaar runs (premium): the page starts and ends a run, and asks how far it got (to mark the sellers you visited)
    const runInfo = r => (r ? { key: r.key, title: r.title, n: r.ids.length, pos: r.pos, seen: r.seen, skipped: Object.keys(r.skip).length, edits: r.edits, at: r.at, last: r.last, next: (runNext(r, r.pos) || {}).id || 0 } : null);
    const tellRun = () => { de.setAttribute('data-gc-run', JSON.stringify(runInfo(getRun()))); document.dispatchEvent(new Event('gc:run')); };
    document.addEventListener('gc:runstart', () => {
      let r = null;
      try { const a = JSON.parse(de.getAttribute('data-gc-runstart') || 'null'); if (a && typeof a === 'object') r = cleanRun(Object.assign(a, { pos: -1, seen: {}, skip: {}, chk: {}, edits: {}, offered: {}, offer: 0, trail: [], at: Date.now(), last: Date.now() })); } catch (e) { /* none */ }
      if (r) sset('run', r);
      tellRun();
    });
    document.addEventListener('gc:runend', () => { sset('run', null); tellRun(); });
    document.addEventListener('gc:runget', async () => { await freshRun(); tellRun(); });
    tellRun();
    document.addEventListener('gc:sync', async () => {
      const res = await run('tap');
      de.setAttribute('data-gc-sync-result', JSON.stringify(res || {}));
      document.dispatchEvent(new Event('gc:synced'));
    });
  }
  async function init() {
    if (window.top !== window.self) return; // not inside Torn's iframes
    try { await loadShared(); } catch (e) { /* fine without */ }
    state = loadState(); mergeShared();
    if (location.origin === cfg.site()) { initSite(); return; }
    mount();
    runOnLoad();
    setInterval(runTick, 30000); // a bazaar run: the seller Next points to is looked at again while you use the run
    setInterval(mount, 3000); // Torn sometimes rebuilds the page
    setInterval(stepAside, 400);
    window.addEventListener('scroll', stepAside, { passive: true });
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Gilded Compass settings', openSetup);
    const auto = () => { if (!document.hidden && cfg.ready() && !state.needsSetup && Date.now() - (state.lastRun || 0) > AUTO_EVERY) run('auto'); };
    setTimeout(auto, 5000);
    setInterval(auto, 60000);
    // (bazaars are checked only from your Gilded Compass list: when it opens and when you press Check now)
    setTimeout(() => { if (cfg.ready() && !keyMissing()) checkKey().catch(() => {}); }, 3000);
  }

  if (typeof module !== 'undefined') {
    module.exports = { VERSION, parseBuy, normalizeLog, logTypeList, isBazaarBuy, isFromBazaar,
      // everything the button, the settings box and the site page call; a missing one makes the test fail to load
      wired: { tap, openSite, siteUrl, showOpenLink, openSetup, renderSetup, onSetup, setMsg, setStatus, statusText, run, readRange,
        sendToSite, siteMe, signIn, token, debugSample, initSite, init, mount, attachPointer, placeBtn, stepAside, setBtn,
        checkBazaars, paced, nextToCheck, mySellers, postChecks, itemsIfDue, parseBazaar, parseName, recoverKey, recheckKey,
        checkKey, keyMissing, setMissing, missingText, showKeyErr, checkAll, runAll, recentChecks, takeLock, reportSynced,
        cleanRun, getRun, runState, runLastState, runNext, runHere, runLookAhead, runWatch, renderRunBar, onRunBar, runOnLoad, freshRun, runGo, runBack,
        runPin, runNoteSave, runKey, runTick } };
  }
  if (typeof document !== 'undefined' && !globalThis.__GC_TEST) init();
})();
