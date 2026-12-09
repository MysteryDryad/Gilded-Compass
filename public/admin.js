// Gilded Compass owner dashboard. Loaded only when the site owner taps 🛠: the page makes that button only when the site says
// the signed-in player is the owner, and every /api/admin/* request is checked again on the site (anyone else gets "not
// found"). No data lives in this file; it all comes from those requests. Everything shown goes through esc().
(function () {
  'use strict';
  const A = window.GCOwnerAPI;
  if (!A || window.GCAdmin) return;
  const { getJSON, esc, fmt, profile } = A;

  const dayText = s => s ? new Date(s * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const timeText = s => new Date(s * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ago = (s, now) => {
    if (!s) return 'never';
    const d = Math.max(0, now - s);
    return d < 120 ? 'just now' : d < 3600 ? Math.round(d / 60) + ' min ago' : d < 86400 ? Math.round(d / 3600) + ' h ago' : Math.round(d / 86400) + ' d ago';
  };
  const mb = b => (b / 1048576).toFixed(b < 10485760 ? 2 : 1) + ' MB';
  const n = (v, word) => `${fmt(v)} ${word}${Number(v) === 1 ? '' : 's'}`; // "1 upload", "2 uploads"
  const who = (name, uid) => `<a class="adm-who" href="${profile(uid)}" target="_blank" rel="noopener noreferrer">${esc(name || 'Player ' + uid)}</a> <span class="adm-id">[${Number(uid)}]</span>`;
  const call = async (path, body) => {
    const j = await getJSON(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    if (j._status !== 200) throw new Error(j.error || 'The site answered HTTP ' + j._status);
    return j;
  };

  const CSS = `
  body.in-admin { overflow: hidden; }
  #gcAdmin { position: fixed; inset: 0; z-index: 60; overflow: auto; background: var(--bg); color: var(--text); }
  #gcAdmin[hidden] { display: none; }
  .adm-wrap { max-width: 1100px; margin: 0 auto; padding: 18px 16px 60px; }
  .adm-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 6px; }
  .adm-head h2 { margin: 0; font-size: 20px; color: var(--gold); flex: 1; min-width: 200px; }
  .adm-sub { color: var(--muted); font-size: 13px; margin: 0 0 14px; }
  .adm-msg { min-height: 18px; font-size: 13px; color: var(--muted); margin: 0 0 10px; }
  .adm-msg.err { color: var(--red); }
  .adm-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .adm-stat { border: 1px solid var(--line); border-radius: 14px; background: var(--card); padding: 12px 14px; box-shadow: var(--shadow); }
  .adm-stat .k { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .06em; }
  .adm-stat .v { font-size: 24px; font-weight: 700; margin: 2px 0; font-variant-numeric: tabular-nums; }
  .adm-stat .s { color: var(--muted); font-size: 12.5px; }
  .adm-card { border: 1px solid var(--line); border-radius: 16px; background: var(--card); padding: 14px 16px; margin-bottom: 14px; box-shadow: var(--shadow); }
  .adm-card h3 { margin: 0 0 8px; font-size: 13px; letter-spacing: .08em; text-transform: uppercase; color: var(--gold); }
  .adm-card p { color: var(--muted); font-size: 13px; margin: 6px 0; }
  .adm-tools { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
  .adm-tools input, .adm-tools select, .adm-edit input { padding: 8px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--card2); color: var(--text); font: inherit; font-size: 13.5px; }
  .adm-tools input { flex: 1; min-width: 160px; }
  .adm-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 9px 0; border-top: 1px dashed var(--line); font-size: 13.5px; }
  .adm-row:first-child { border-top: 0; }
  .adm-row .p { flex: 1 1 220px; min-width: 0; }
  .adm-row .m { color: var(--muted); font-size: 12.5px; }
  .adm-row .m b { color: var(--text); font-weight: 600; }
  .adm-who { color: var(--text); font-weight: 700; text-decoration: none; }
  .adm-who:hover { color: var(--gold); }
  .adm-id { color: var(--muted); font-size: 12px; }
  .adm-prem { display: inline-block; border-radius: 999px; padding: 2px 9px; font-size: 12px; font-weight: 700; border: 1px solid var(--line); color: var(--muted); }
  .adm-prem.on { background: var(--gold); border-color: var(--gold); color: var(--on-gold, #1a1405); }
  .adm-note { color: var(--muted); font-size: 12px; font-style: italic; flex-basis: 100%; }
  .adm-btn { padding: 5px 11px; border-radius: 999px; border: 1px solid var(--line); background: var(--card2); color: var(--text); cursor: pointer; font: inherit; font-size: 12.5px; white-space: nowrap; }
  .adm-btn:hover { border-color: var(--gold); }
  .adm-btn.gold { background: var(--gold); border-color: var(--gold); color: var(--on-gold, #1a1405); font-weight: 700; }
  .adm-btn.danger { color: var(--red); }
  .adm-btn.armed { background: var(--red); border-color: var(--red); color: #fff; }
  .adm-edit { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 10px; border-radius: 12px; background: var(--card2); }
  .adm-edit label { color: var(--muted); font-size: 12.5px; display: flex; align-items: center; gap: 6px; }
  .adm-edit input[type=number] { width: 80px; }
  .adm-edit input[type=text] { min-width: 180px; flex: 1; }
  .adm-set { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 8px 0; }
  .adm-set label { color: var(--muted); font-size: 13px; display: flex; align-items: center; gap: 6px; }
  .adm-set input { width: 80px; padding: 7px 10px; border-radius: 999px; border: 1px solid var(--line); background: var(--card2); color: var(--text); font: inherit; }
  .adm-more { margin-top: 8px; }
  .adm-empty { color: var(--muted); font-size: 13px; padding: 6px 0; }
  `;

  let root = null;
  const st = { q: '', sort: 'seen', offset: 0, rows: [], total: 0, now: 0, editing: null };
  const $a = id => root.querySelector('#' + id);
  function msg(text, err) { const m = $a('admMsg'); m.textContent = text || ''; m.classList.toggle('err', !!err); }

  function build() {
    if (root) return;
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    root = document.createElement('section');
    root.id = 'gcAdmin'; root.hidden = true; root.setAttribute('aria-label', 'Owner dashboard');
    const me = A.me() || {};
    root.innerHTML = `<div class="adm-wrap">
      <div class="adm-head"><h2>🛠 Owner dashboard</h2>
        <button class="adm-btn" data-act="refresh" type="button">⟳ Refresh</button><button class="adm-btn gold" data-act="close" type="button">← Back to my list</button></div>
      <p class="adm-sub">Only you can see this: ${who(me.name, me.uid)}. Anyone else who signs in gets no button, and the site refuses them this data.</p>
      <p class="adm-msg" id="admMsg" role="status"></p>
      <div class="adm-cards" id="admCards"></div>
      <div class="adm-card"><h3>Players</h3>
        <div class="adm-tools"><input id="admQ" type="search" placeholder="Search a name or player id" autocomplete="off" aria-label="Search players">
          <select id="admSort" aria-label="Sort players"><option value="seen">Last seen</option><option value="joined">Newest</option><option value="purchases">Most purchases</option><option value="premium">Premium</option><option value="name">Name A–Z</option></select></div>
        <div id="admPlayers"></div><button class="adm-btn adm-more" id="admMore" type="button" hidden>Show more</button></div>
      <div class="adm-card"><h3>Xanax payments</h3><p id="admRead"></p><div id="admPay"></div></div>
      <div class="adm-card"><h3>Busiest today</h3><div id="admBusy"></div></div>
      <div class="adm-card"><h3>Premium settings</h3>
        <p>Every player gets the free trial once (new players when they first sign in; everyone who was here at launch got it then). Each Xanax sent to you with the message "Gilded Compass" adds the days below, on top of what they have. A change applies to trials and Xanax from now on.</p>
        <div class="adm-set"><label>Free trial <input id="admTrial" type="number" min="0" max="60"> days</label>
          <label>1 Xanax = <input id="admXan" type="number" min="1" max="365"> days</label><button class="adm-btn gold" id="admSave" type="button">Save</button></div></div>
      <div class="adm-card"><h3>Your changes</h3><div id="admLog"></div></div>
    </div>`;
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    let qT = null;
    $a('admQ').addEventListener('input', e => { clearTimeout(qT); qT = setTimeout(() => { st.q = e.target.value.trim(); loadPlayers(false); }, 250); });
    $a('admSort').addEventListener('change', e => { st.sort = e.target.value; loadPlayers(false); });
    $a('admMore').addEventListener('click', () => loadPlayers(true));
    $a('admSave').addEventListener('click', saveSettings);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !root.hidden) close(); });
  }

  async function loadOverview() {
    const o = await call('/api/admin/overview');
    st.now = o.now;
    const P = o.players, D = o.data, S = o.sellers;
    const card = (k, v, s) => `<div class="adm-stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
    $a('admCards').innerHTML = card('Players', fmt(P.players), `${fmt(P.new7)} new this week`)
      + card('Active', fmt(P.today), `today · ${fmt(P.week)} this week`)
      + card('Premium', fmt(P.premium), `active now · ${fmt(P.paid)} paid · ${fmt(P.xanaxWeek)} Xanax this week`)
      + card('Purchases stored', fmt(D.purchases), `${n(D.bundles, 'upload')} · ${mb(D.bytes)}`)
      + card('Sellers tracked', fmt(S.sellers), `${fmt(S.checkedToday)} checked today · ${fmt(S.open)} open`);
    const C = o.caps || {};
    $a('admBusy').innerHTML = (o.busiest.length ? o.busiest.map(b => `<div class="adm-row"><span class="p">${who(b.name, b.uid)}</span>
        <span class="m">${[[b.checks, 'check'], [b.changes, 'change'], [b.purchases, 'purchase'], [b.uploads, 'upload']].map(([v, w]) => `<b>${fmt(v)}</b> ${w}${v === 1 ? '' : 's'}`).join(' · ')}</span></div>`).join('')
      : '<div class="adm-empty">Nobody has used the site yet today (the day starts at 00:00 Torn time).</div>')
      + `<p>Daily limit per player: ${fmt(C.cks)} checks, ${fmt(C.changes)} changes, ${fmt(C.purchases)} purchases, ${fmt(C.uploads)} uploads. A player near these is worth a look.</p>`;
    $a('admTrial').value = o.premium.trialDays; $a('admXan').value = o.premium.daysPerXanax;
  }

  async function loadPlayers(more) {
    if (!more) { st.offset = 0; st.rows = []; }
    const qs = new URLSearchParams({ q: st.q, sort: st.sort, offset: String(st.offset) });
    const j = await call('/api/admin/players?' + qs).catch(e => { msg(e.message, true); return null; });
    if (!j) return;
    st.now = j.now; st.total = j.total; st.trialDays = j.trialDays || 14; st.rows = st.rows.concat(j.rows); st.offset = st.rows.length;
    renderPlayers();
  }
  const FOREVER = 4102444800; // the site owner's premium (1 Jan 2100): always on, kept so by the site
  function premText(r) {
    if (r.premium_until >= FOREVER) return '<span class="adm-prem on" title="The site owner always has premium">Premium · always (site owner)</span>';
    if (!(r.premium_until > st.now)) return '<span class="adm-prem">No premium</span>';
    const left = Math.ceil((r.premium_until - st.now) / 86400), trial = r.trial_at && r.premium_until <= r.trial_at + st.trialDays * 86400 + 60;
    return `<span class="adm-prem on" title="Until ${esc(dayText(r.premium_until))}">${trial ? 'Trial' : 'Premium'} · ${left} day${left === 1 ? '' : 's'} left</span>`
      + (r.xanax ? ` <span class="m">${fmt(r.xanax)} Xanax</span>` : '');
  }
  function renderPlayers() {
    $a('admPlayers').innerHTML = st.rows.length ? st.rows.map(r => `<div class="adm-row" data-uid="${Number(r.uid)}">
        <span class="p">${who(r.name, r.uid)}<br><span class="m">joined ${esc(dayText(r.created))} · seen ${esc(ago(r.last_seen, st.now))} · synced ${esc(ago(r.last_upload, st.now))}</span></span>
        <span class="m"><b>${fmt(r.purchases)}</b> purchases · <b>${fmt(r.sellers || 0)}</b> sellers</span>
        ${premText(r)}
        ${r.premium_until >= FOREVER ? '' : `<button class="adm-btn" data-act="add" data-days="30" type="button">+30 days</button>
        <button class="adm-btn" data-act="edit" type="button">More…</button>`}
        ${r.premium_note ? `<span class="adm-note">Note: ${esc(r.premium_note)}</span>` : ''}
        ${st.editing === Number(r.uid) ? editor(r) : ''}
      </div>`).join('')
      : `<div class="adm-empty">${st.q ? 'No player matches that.' : 'No players yet.'}</div>`;
    $a('admMore').hidden = st.rows.length >= st.total;
    $a('admMore').textContent = `Show more (${fmt(st.total - st.rows.length)} left)`;
  }
  function editor(r) {
    const until = r.premium_until > st.now ? new Date(r.premium_until * 1000).toISOString().slice(0, 10) : '';
    return `<div class="adm-edit">
      <label>Add or take off <input type="number" data-f="days" value="7" min="-3650" max="3650"> days</label><button class="adm-btn" data-act="days" type="button">Apply</button>
      <label>or until <input type="date" data-f="until" value="${esc(until)}"></label><button class="adm-btn" data-act="until" type="button">Set</button>
      <label style="flex:1">Note <input type="text" data-f="note" maxlength="200" value="${esc(r.premium_note || '')}" placeholder="e.g. paid 1 Xanax by trade, giveaway"></label><button class="adm-btn" data-act="note" type="button">Save note</button>
      <button class="adm-btn danger" data-act="remove" type="button">Remove premium</button><button class="adm-btn" data-act="cancel" type="button">Close</button>
    </div>`;
  }

  async function loadPayments() {
    const j = await call('/api/admin/payments');
    const r = j.read;
    $a('admRead').innerHTML = !r ? 'Not read yet. Your 🧭 userscript reads your "Item receive" log after each sync on Torn (every 15 minutes while Torn is open, or when you tap 🧭), and only Xanax received since premium launched (' + esc(dayText(j.launch)) + ') count.'
      : r.error ? `<b style="color:var(--red)">Last try ${esc(ago(r.at, j.now))} failed:</b> ${esc(r.error)} (your key needs log access; "Create the key for me" makes one that has it).`
      : `Your log was last read ${esc(ago(r.at, j.now))}. Each Xanax sent with the message "Gilded Compass" adds ${fmt(j.daysPerXanax)} days to the sender's premium; other items, and Xanax without that message, are ignored.`
        + (r.ignored ? ` <b>That read found ${fmt(r.ignored)} Xanax without the message</b> (not counted: if one was meant for Gilded Compass, check your Torn log for who sent it and add days to them in Players).` : '');
    const stat = p => p.status === 'credited' ? `<span class="adm-prem on">+${fmt(p.days)} days</span>` : p.status === 'undone' ? '<span class="adm-prem">Undone</span>'
      : p.status === 'deleted' ? '<span class="adm-prem">Player deleted their data</span>' : '<span class="adm-prem" style="color:var(--red)">Needs you</span>';
    $a('admPay').innerHTML = j.rows.length ? j.rows.map(p => `<div class="adm-row" data-log="${esc(p.log_id)}">
        <span class="m">${esc(timeText(p.t))}</span>
        <span class="p"><b>${fmt(p.qty)} Xanax</b> from ${p.sender ? who(p.sender_name, p.sender) : p.status === 'deleted' ? '<i>a player</i>' : '<i>an anonymous sender</i>'}${p.uid && p.uid !== p.sender ? ' → given to ' + who(p.uid_name, p.uid) : ''}</span>
        ${stat(p)}
        ${p.status === 'credited' ? '<button class="adm-btn danger" data-act="undo" type="button">Undo</button>' : ''}
        ${p.status === 'attention' || p.status === 'undone' ? '<span class="adm-edit" style="flex-basis:auto;padding:4px 8px"><label>Give to player id <input type="number" data-f="to" min="1" style="width:110px"></label><button class="adm-btn gold" data-act="give" type="button">Give</button></span>' : ''}
      </div>`).join('')
      : '<div class="adm-empty">No Xanax with the message "Gilded Compass" received since premium launched.</div>';
  }
  async function payment(log, body) {
    msg('Saving…');
    try { await call('/api/admin/payment', Object.assign({ log_id: log }, body)); msg('Saved.'); await Promise.all([loadPayments(), loadPlayers(false), loadOverview(), loadLog()]); }
    catch (e) { msg(e.message, true); }
  }
  async function loadLog() {
    const j = await call('/api/admin/log');
    $a('admLog').innerHTML = j.rows.length ? j.rows.map(r => `<div class="adm-row"><span class="m">${esc(timeText(r.t))}</span>
        <span class="p">${esc(r.action)}${r.target ? ' · ' + who(r.target_name, r.target) : ''}${r.detail ? ` <span class="m">(${esc(r.detail)})</span>` : ''}</span></div>`).join('')
      : '<div class="adm-empty">Nothing changed yet. Premium you add or remove, and settings you change, are listed here.</div>';
  }

  async function premium(uid, body, done) {
    msg('Saving…');
    try {
      const j = await call('/api/admin/premium', Object.assign({ uid }, body));
      const i = st.rows.findIndex(r => Number(r.uid) === uid);
      if (i >= 0) Object.assign(st.rows[i], j.row);
      if (done) st.editing = null;
      renderPlayers(); msg(`Saved for ${j.row.name || 'player ' + uid}.`);
      loadLog().catch(() => {}); loadOverview().catch(() => {});
    } catch (e) { msg(e.message, true); }
  }
  let armT = null;
  function onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, row = b.closest('[data-uid]'), uid = row ? Number(row.dataset.uid) : 0, pay = b.closest('[data-log]');
    if (pay && act === 'undo') { // two taps
      if (!b.classList.contains('armed')) { b.classList.add('armed'); b.textContent = 'Tap again to undo'; clearTimeout(armT); armT = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Undo'; }, 4000); return; }
      return payment(pay.dataset.log, { action: 'undo' });
    }
    if (pay && act === 'give') { const to = Math.trunc(Number(pay.querySelector('[data-f="to"]').value)); if (!(to > 0)) return msg('Type the player id to give it to.', true); return payment(pay.dataset.log, { action: 'credit', uid: to }); }
    const f = name => row && row.querySelector(`[data-f="${name}"]`);
    if (act === 'close') return close();
    if (act === 'refresh') return loadAll();
    if (act === 'add') return premium(uid, { days: Number(b.dataset.days) });
    if (act === 'edit') { st.editing = st.editing === uid ? null : uid; return renderPlayers(); }
    if (act === 'cancel') { st.editing = null; return renderPlayers(); }
    if (act === 'days') { const d = Math.trunc(Number(f('days').value)); if (!d) return msg('Type a number of days (minus to take some off).', true); return premium(uid, { days: d }); }
    if (act === 'until') { const v = f('until').value; if (!v) return msg('Pick a date.', true); return premium(uid, { until: Math.floor(Date.parse(v + 'T23:59:59Z') / 1000) }); }
    if (act === 'note') return premium(uid, { note: f('note').value });
    if (act === 'remove') { // two taps, so it can't happen by accident
      if (!b.classList.contains('armed')) { b.classList.add('armed'); b.textContent = 'Tap again to remove'; clearTimeout(armT); armT = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Remove premium'; }, 4000); return; }
      return premium(uid, { remove: true }, true);
    }
  }
  async function saveSettings() {
    msg('Saving…');
    try {
      const v = await call('/api/admin/settings', { trialDays: Number($a('admTrial').value), daysPerXanax: Number($a('admXan').value) });
      $a('admTrial').value = v.trialDays; $a('admXan').value = v.daysPerXanax;
      msg('Premium settings saved.'); loadLog().catch(() => {});
    } catch (e) { msg(e.message, true); }
  }

  async function loadAll() {
    msg('Loading…');
    try { await Promise.all([loadOverview(), loadPlayers(false), loadPayments(), loadLog()]); msg(''); }
    catch (e) { msg(e.message, true); }
  }
  function open() { build(); root.hidden = false; document.body.classList.add('in-admin'); root.scrollTop = 0; loadAll(); }
  function close() { if (root) root.hidden = true; document.body.classList.remove('in-admin'); }
  window.GCAdmin = { open, close };
})();
