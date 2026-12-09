// Gilded Compass Worker (multi-user).
// - Anyone signs in with their own Torn API key: the key is used once to ask Torn who they are, then forgotten.
//   They get a random sign-in token; only its hash is stored.
// - Each user's bazaar purchases (sent by the userscript) are stored under their player id and only shown to them.
// - Bazaar Open/Closed flags and seller names are checked by each player's own 🧭 userscript with their own key
//   (public Torn info) and sent here; the site never calls Torn for them. The site only works with the userscript.
// - Free plan budget (per day, reset 00:00 UTC): 100,000 rows written, 5,000,000 rows read. Writes are the scarce part:
//   purchases are stored in bundles (one row per upload), each player's seller list is one row, a seller's status row is
//   only written when something about them changed, and every index costs an extra row per write.
import { statusChanged, validIds, validBuy, validResult, newToken, sha256hex, bearer, looksLikeKey } from './logic.mjs';

const SCHEMA = [
  // synced_to: the newest log entry a device has finished reading and sending (other devices start from there)
  // last_seen: last opened the list (written at most once an hour). premium_until / premium_note: unused since v15 (the
  // premium table)
  'CREATE TABLE IF NOT EXISTS users (uid INTEGER PRIMARY KEY, name TEXT, created INTEGER NOT NULL, last_upload INTEGER NOT NULL DEFAULT 0, synced_to INTEGER NOT NULL DEFAULT 0, premium_until INTEGER NOT NULL DEFAULT 0, premium_note TEXT, last_seen INTEGER NOT NULL DEFAULT 0)',
  // premium per player: until = premium ends then; trial_at = when they got the free trial (once per Torn account). "Delete my
  // data" clears the note and keeps only an end date still to come (premium they can come back to) and trial_at.
  'CREATE TABLE IF NOT EXISTS premium (uid INTEGER PRIMARY KEY, until INTEGER NOT NULL DEFAULT 0, note TEXT, trial_at INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0)',
  // Xanax sent to the site owner, read from the owner's "Item receive" log by the owner's userscript: one row per log entry
  // (status: credited, undone, attention = anonymous / no sender, deleted = the player deleted their data: who is gone);
  // `at` = when the site took it in. Only Xanax sent with "Gilded Compass" in the message are stored.
  'CREATE TABLE IF NOT EXISTS payments (log_id TEXT PRIMARY KEY, t INTEGER NOT NULL, sender INTEGER, qty INTEGER NOT NULL DEFAULT 0, days INTEGER NOT NULL DEFAULT 0, uid INTEGER, status TEXT NOT NULL, at INTEGER NOT NULL)',
  // what the site owner changed in the owner dashboard (who, for whom, what)
  'CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY, t INTEGER NOT NULL, actor INTEGER NOT NULL, target INTEGER, action TEXT NOT NULL, detail TEXT)',
  'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, uid INTEGER NOT NULL, created INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid)',
  // one row per upload: data = JSON [[ts, seller, [[item, qty]], cost_each, cost_total, log id], ...]
  'CREATE TABLE IF NOT EXISTS pbatches (seq INTEGER PRIMARY KEY, uid INTEGER NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL, tmax INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS pbatches_uid ON pbatches(uid)',
  // one row per player: JSON list of the sellers they bought from
  'CREATE TABLE IF NOT EXISTS usets (uid INTEGER PRIMARY KEY, sellers TEXT NOT NULL)',
  // each player's top 100 sellers (worked out by their page); their userscript checks these more often
  'CREATE TABLE IF NOT EXISTS tops (uid INTEGER NOT NULL, seller INTEGER NOT NULL, PRIMARY KEY (uid, seller)) WITHOUT ROWID',
  // neg: the players whose own key confirmed a "no bazaar" / "account gone" / "private" answer (JSON list of uids; "*" =
  // everyone, for answers stored before v13). Anyone else sees that seller as not checked yet, so their key checks it once:
  // one player (or a modified script) can't hide a seller from everybody else's list.
  'CREATE TABLE IF NOT EXISTS status (id INTEGER PRIMARY KEY, is_open INTEGER, has_bazaar INTEGER, missing INTEGER NOT NULL DEFAULT 0, t INTEGER NOT NULL DEFAULT 0, top INTEGER NOT NULL DEFAULT 0, kind INTEGER NOT NULL DEFAULT 2, name TEXT, name_t INTEGER NOT NULL DEFAULT 0, u INTEGER NOT NULL DEFAULT 0, ck INTEGER NOT NULL DEFAULT 0, neg TEXT NOT NULL DEFAULT \'[]\')',
  'CREATE INDEX IF NOT EXISTS status_u ON status(u)',
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)',
  // per player and seller: pinned / has a note (only that a note exists; the text stays on their device) = never dropped;
  // hide = when the player removed it (0 = not removed): off their list until they buy from it again or restore it
  'CREATE TABLE IF NOT EXISTS keeps (uid INTEGER NOT NULL, seller INTEGER NOT NULL, pin INTEGER NOT NULL DEFAULT 0, note INTEGER NOT NULL DEFAULT 0, hide INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (uid, seller)) WITHOUT ROWID',
  "INSERT OR IGNORE INTO meta (k, v) VALUES ('schemaV', '15')",
  "INSERT OR IGNORE INTO meta (k, v) VALUES ('premium_launch', CAST(strftime('%s','now') AS TEXT))"
];
const FATAL_CODES = new Set([1, 2, 10, 13, 16, 18]); // key missing, wrong, owner jailed, inactive, too low, paused
const SESSION_DAYS = 180;
const TOP_TIER = 100;
// One player per day (generous for a real first sync; stops one person draining the shared allowance).
// Workers Paid (since 2026-11-13) includes 50 million rows written a month; these caps keep one player's worst day near
// 150,000 written rows (a few cents), while a real first sync of a big history (26,000 purchases, 4,000 sellers) fits easily.
const DAY_CAP = { purchases: 300000, sellers: 40000, uploads: 2000, tops: 200, changes: 20000, items: 5, keeps: 3000, cks: 100000 };
const CK_EVERY = 150; // a seller's "last checked" time is written at most every 2.5 minutes (so a 5-minute "recent" is always true)
const KEEP_MAX = 3000; // pinned, noted or removed sellers per player
const HIDDEN = '(SELECT seller FROM keeps WHERE uid = ?1 AND hide > 0)'; // the player's removed sellers (?1 = uid)
// Everyone's list covers the last 60 days of bazaar purchases: older purchases are refused and deleted, and a seller not
// bought from in 60 days drops off (new sellers take their place). Keeps the database small.
const HISTORY_DAYS = 60;
const PREMIUM_DAYS = 90; // premium: 3 months
const PREMIUM_GRACE = 30 * 86400; // after premium ends, the older purchases are kept this long (in case they renew)
const historyStart = () => now() - HISTORY_DAYS * 86400;
const lookbackFor = me => (me && me.premiumUntil > now() ? PREMIUM_DAYS : HISTORY_DAYS);
const startFor = me => now() - lookbackFor(me) * 86400;
const now = () => Math.floor(Date.now() / 1000);
const HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: HEADERS });
// Free Workers get about 10 ms of CPU per request, so big replies are glued together as text (no parsing of purchases).
const rawJson = text => new Response(text, { headers: HEADERS });
const inner = arr => (arr && arr.length > 2 ? arr.slice(1, -1) : ''); // "[a,b]" -> "a,b"
const MY_SELLERS = '(SELECT value FROM json_each((SELECT sellers FROM usets WHERE uid = ?1)))'; // the signed-in player's sellers

async function withSchema(env, fn) {
  try { return await fn(); }
  catch (e) {
    if (!/no such table/i.test(String(e && e.message))) throw e;
    await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
    return fn();
  }
}
// Changes for databases made earlier. v2: fewer indexes (each one adds a written row to every write).
// v3: one `u` column (when anything about a seller last changed) with an index, so the status poll reads only changed rows.
// v4: purchases in bundles, seller lists as one row per player, top 100 in its own small table (old tables copied, then dropped).
// v5: bazaar checks moved to the players' userscripts; the old cron's indexes (each an extra written row per change) go.
// v6: 60 days of history for everyone: each bundle knows its newest purchase (tmax) so old ones can be dropped; no per-player range.
// v7: pinned sellers and sellers with a note (keeps) stay on the list for good.
// v8: a player can remove a seller from their list (keeps.hide).
// v9: keeps.hide holds when it was removed, so a later purchase from that seller brings it back.
// v10: status.ck = when any player last checked the seller (the first check counts for every player who buys there).
// v11: users.synced_to (one "last synced" point for all of a player's devices).
// v12: every seller marked "no bazaar" or "no such player" goes back to "not checked yet" (some were marked wrongly), and is
// checked again the next time it is shown.
const SCHEMA_VERSION = 15;
const MIGRATIONS = {
  2: ['CREATE INDEX IF NOT EXISTS status_kind ON status(kind)', 'DROP INDEX IF EXISTS status_kind_t', 'DROP INDEX IF EXISTS status_name'],
  3: ['ALTER TABLE status ADD COLUMN u INTEGER NOT NULL DEFAULT 0', 'UPDATE status SET u = MAX(t, name_t) WHERE u = 0 AND (t > 0 OR name_t > 0)',
      'CREATE INDEX IF NOT EXISTS status_u ON status(u)', 'DROP INDEX IF EXISTS status_t'],
  4: ['CREATE TABLE IF NOT EXISTS pbatches (seq INTEGER PRIMARY KEY, uid INTEGER NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS pbatches_uid ON pbatches(uid)',
      'CREATE TABLE IF NOT EXISTS usets (uid INTEGER PRIMARY KEY, sellers TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS tops (uid INTEGER NOT NULL, seller INTEGER NOT NULL, PRIMARY KEY (uid, seller)) WITHOUT ROWID',
      'CREATE INDEX IF NOT EXISTS tops_seller ON tops(seller)',
      'INSERT INTO pbatches (uid, n, data) SELECT uid, COUNT(*), json_group_array(json_array(ts, seller, json(items), ce, ct, id)) FROM purchases GROUP BY uid, rowid / 1000',
      'INSERT OR IGNORE INTO usets (uid, sellers) SELECT uid, json_group_array(seller) FROM user_sellers GROUP BY uid',
      'INSERT OR IGNORE INTO tops (uid, seller) SELECT uid, seller FROM user_sellers WHERE top = 1',
      'DROP TABLE IF EXISTS purchases', 'DROP TABLE IF EXISTS user_sellers'],
  5: ['DROP INDEX IF EXISTS status_kind', 'DROP INDEX IF EXISTS tops_seller', "DELETE FROM meta WHERE k IN ('error', 'rr', 'itemsAt') OR k LIKE 'win:%' OR k LIKE 'cool:%' OR k LIKE 'retop:%'"],
  6: ['ALTER TABLE pbatches ADD COLUMN tmax INTEGER NOT NULL DEFAULT 0',
      "UPDATE pbatches SET tmax = (SELECT MAX(json_extract(value, '$[0]')) FROM json_each(pbatches.data))",
      "DELETE FROM meta WHERE k LIKE 'set:%'"],
  7: ['CREATE TABLE IF NOT EXISTS keeps (uid INTEGER NOT NULL, seller INTEGER NOT NULL, pin INTEGER NOT NULL DEFAULT 0, note INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (uid, seller)) WITHOUT ROWID'],
  8: ['ALTER TABLE keeps ADD COLUMN hide INTEGER NOT NULL DEFAULT 0'],
  9: ["UPDATE keeps SET hide = CAST(strftime('%s', 'now') AS INTEGER) WHERE hide = 1"],
  10: ['ALTER TABLE status ADD COLUMN ck INTEGER NOT NULL DEFAULT 0'],
  11: ['ALTER TABLE users ADD COLUMN synced_to INTEGER NOT NULL DEFAULT 0'],
  12: [`UPDATE status SET is_open = NULL, has_bazaar = NULL, missing = 0, t = 0, ck = 0, u = CAST(strftime('%s', 'now') AS INTEGER),
        name_t = CASE WHEN name = '(not found)' THEN 0 ELSE name_t END, name = CASE WHEN name = '(not found)' THEN NULL ELSE name END
        WHERE has_bazaar = 0 OR missing = 1`],
  // who confirmed a negative answer; the ones stored so far (all from 0.5.10+ userscripts) count as confirmed by everyone
  13: [`ALTER TABLE status ADD COLUMN neg TEXT NOT NULL DEFAULT '[]'`, `UPDATE status SET neg = '["*"]' WHERE has_bazaar = 0 OR missing > 0`],
  14: ['ALTER TABLE users ADD COLUMN premium_until INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE users ADD COLUMN premium_note TEXT',
    'ALTER TABLE users ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0',
    'CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY, t INTEGER NOT NULL, actor INTEGER NOT NULL, target INTEGER, action TEXT NOT NULL, detail TEXT)'],
  // premium goes live: its own table (premium the owner gave by hand moves over), and every player already here gets the
  // free trial from today (on top of any premium they have); Xanax count from now on (premium_launch)
  15: ['CREATE TABLE IF NOT EXISTS premium (uid INTEGER PRIMARY KEY, until INTEGER NOT NULL DEFAULT 0, note TEXT, trial_at INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS payments (log_id TEXT PRIMARY KEY, t INTEGER NOT NULL, sender INTEGER, qty INTEGER NOT NULL DEFAULT 0, days INTEGER NOT NULL DEFAULT 0, uid INTEGER, status TEXT NOT NULL, at INTEGER NOT NULL)',
    `INSERT OR IGNORE INTO premium (uid, until, note, updated) SELECT uid, premium_until, premium_note, CAST(strftime('%s','now') AS INTEGER) FROM users WHERE premium_until > 0 OR premium_note IS NOT NULL`,
    `INSERT INTO premium (uid, until, trial_at, updated) SELECT uid, CAST(strftime('%s','now') AS INTEGER) + 86400 * COALESCE((SELECT json_extract(v, '$.trialDays') FROM meta WHERE k = 'premium'), 14), CAST(strftime('%s','now') AS INTEGER), CAST(strftime('%s','now') AS INTEGER) FROM users WHERE true
      ON CONFLICT(uid) DO UPDATE SET until = MAX(premium.until, excluded.trial_at) + (excluded.until - excluded.trial_at), trial_at = excluded.trial_at, updated = excluded.updated
      WHERE premium.trial_at = 0`,
    "INSERT OR REPLACE INTO meta (k, v) VALUES ('premium_launch', CAST(strftime('%s','now') AS TEXT))",
    // 1 Xanax = 2 weeks: a dashboard Save before launch kept the old default (30); any other number chosen stays
    "UPDATE meta SET v = json_set(v, '$.daysPerXanax', 14) WHERE k = 'premium' AND json_valid(v) AND json_extract(v, '$.daysPerXanax') = 30"]
};
// A negative answer ("no bazaar", "account gone", "private") not confirmed by this player's own key is shown to them as "not
// checked yet": SQL for a status row `s` and the player ?1, and the same in JS.
const UNCONFIRMED = `((s.has_bazaar = 0 OR s.missing > 0) AND NOT EXISTS (SELECT 1 FROM json_each(s.neg) WHERE value = ?1 OR value = '*'))`;
function unconfirmed(r, uid) {
  if (!(r.has_bazaar === 0 || r.missing > 0)) return false;
  let n = []; try { n = JSON.parse(r.neg || '[]'); } catch (e) { /* none */ }
  return !n.includes(uid) && !n.includes('*');
}
let migrated = false;
async function migrate(env) {
  if (migrated) return;
  const v = Number(firstV(await metaGet(env, 'schemaV').run())) || 1;
  for (let n = v + 1; n <= SCHEMA_VERSION; n++) {
    if (n === 3) { // one by one: the column may already exist
      for (const q of MIGRATIONS[n]) {
        try { await env.DB.prepare(q).run(); }
        catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }
      }
      await metaSet(env, 'schemaV', n).run();
    } else { // all or nothing
      await env.DB.batch(MIGRATIONS[n].map(q => env.DB.prepare(q)).concat(metaSet(env, 'schemaV', n)));
    }
  }
  migrated = true;
}
const metaSet = (env, k, v) => env.DB.prepare('INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v == null ? null : String(v));
const metaGet = (env, k) => env.DB.prepare('SELECT v FROM meta WHERE k = ?1').bind(k);
const firstV = r => (r && r.results && r.results[0] ? r.results[0].v : null);
const isJson = req => /^application\/json\b/i.test(req.headers.get('Content-Type') || '');

/* ---------- Torn (only at sign-in, with the player's own key) ---------- */
async function torn(env, path, key) {
  const base = env.TORN_BASE || 'https://api.torn.com/v2';
  let r;
  try { r = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(key || '')}`, { headers: { 'User-Agent': 'GildedCompass' } }); }
  catch (e) { return { retry: true }; }
  if (r.status === 429) return { rate: true };
  if (r.status >= 500) return { retry: true };
  let j; try { j = await r.json(); } catch (e) { return { retry: true }; }
  const er = j && j.error;
  if (er) {
    if (er.code === 5) return { rate: true };
    if (er.code === 6 || er.code === 7) return { missing: true };
    if (FATAL_CODES.has(er.code)) return { fatal: `Torn error ${er.code}: ${er.error}`, code: er.code };
    return { retry: true, err: `Torn error ${er.code}: ${er.error}` };
  }
  return { data: j };
}

// Saves results, one UPDATE row per seller (a name found together with the first check goes in the same row write).
// `old` (id -> row as it was): bazaar answers are only written when they changed; t = when the last change was seen.
function saveStatements(env, out, old, uid) {
  const st = [], by = new Map();
  for (const r of out.bazaar) if (!old || statusChanged(old.get(r[0]), r[1], r[2], r[3])) by.set(r[0], { b: r });
  for (const n of out.names) { const e = by.get(n[0]) || {}; e.n = n; by.set(n[0], e); }
  out.changed = [...by.values()].filter(e => e.b).map(e => e.b);
  // [id, is_open, has_bazaar, missing, t, name, name_missing, name_t] (null = leave as it is)
  const rows = [...by.entries()].map(([id, e]) => [id, e.b ? e.b[1] : null, e.b ? e.b[2] : null, e.b ? e.b[3] : null, e.b ? e.b[4] : null,
    e.n ? e.n[1] : null, e.n ? e.n[2] : null, e.n ? e.n[3] : null]);
  if (rows.length) st.push(env.DB.prepare(
    `UPDATE status SET
       is_open = COALESCE(json_extract(j.value, '$[1]'), is_open),
       has_bazaar = COALESCE(json_extract(j.value, '$[2]'), has_bazaar),
       missing = MAX(COALESCE(json_extract(j.value, '$[3]'), missing), COALESCE(json_extract(j.value, '$[6]'), 0)),
       t = COALESCE(json_extract(j.value, '$[4]'), t),
       name = COALESCE(json_extract(j.value, '$[5]'), name),
       name_t = COALESCE(json_extract(j.value, '$[7]'), name_t),
       u = MAX(u, COALESCE(json_extract(j.value, '$[4]'), 0), COALESCE(json_extract(j.value, '$[7]'), 0)),
       neg = CASE WHEN json_extract(j.value, '$[2]') IS NULL THEN neg
                  WHEN json_extract(j.value, '$[2]') = 0 OR json_extract(j.value, '$[3]') > 0 THEN json_array(?2) ELSE '[]' END
     FROM json_each(?1) AS j WHERE status.id = json_extract(j.value, '$[0]')`).bind(JSON.stringify(rows), uid));
  // the same negative answer from another player: they confirmed it too (only written when they are new to the list)
  const negIds = out.bazaar.filter(r => !r[2] || r[3]).map(r => r[0]);
  if (negIds.length) st.push(env.DB.prepare(`UPDATE status SET neg = json_insert(neg, '$[#]', ?1)
     WHERE id IN (SELECT value FROM json_each(?2)) AND (has_bazaar = 0 OR missing > 0) AND json_array_length(neg) < 50
       AND NOT EXISTS (SELECT 1 FROM json_each(status.neg) WHERE value = ?1 OR value = '*')`).bind(uid, JSON.stringify(negIds)));
  return st;
}

/* ---------- cron: hourly housekeeping ---------- */
// No Torn calls: bazaar checks come from the players' userscripts. This only upgrades the database and drops old sign-ins.
async function cron(env) {
  await migrate(env);
  await ownerForever(env).run();
  await env.DB.prepare('DELETE FROM sessions WHERE created < ?1').bind(now() - SESSION_DAYS * 86400).run();
  await prune(env);
}
// Once a day: drop purchases older than 60 days, sellers nobody has bought from in 60 days, and what hangs off them.
// Pinned sellers and sellers with a note (keeps) always stay on their player's list.
// A bundle is dropped when its newest purchase is old; a bundle that straddles the line stays until then (the page and the
// seller lists only count the purchases inside the 60 days).
const LIST_CTE = `WITH x AS (
    SELECT b.uid AS uid, json_extract(p.value, '$[1]') AS s FROM pbatches b, json_each(b.data) p
      WHERE json_extract(p.value, '$[0]') >= (CASE WHEN EXISTS (SELECT 1 FROM premium pr WHERE pr.uid = b.uid AND pr.until > ?3) THEN ?2 ELSE ?1 END)
    UNION ALL SELECT uid, seller FROM keeps WHERE pin = 1 OR note = 1),
  y AS (SELECT uid, json_group_array(DISTINCT s) AS s FROM x
    WHERE NOT EXISTS (SELECT 1 FROM keeps k WHERE k.uid = x.uid AND k.seller = x.s AND k.hide > 0) GROUP BY uid)`;
async function prune(env) {
  const day = new Date().toISOString().slice(0, 10);
  if (firstV(await metaGet(env, 'pruned').run()) === day) return;
  const t = now(), start = historyStart(), start90 = t - PREMIUM_DAYS * 86400;
  const r = await env.DB.batch([
    // purchases older than 60 days; with premium (or premium that ended less than 30 days ago) older than 90 days
    env.DB.prepare('DELETE FROM pbatches WHERE tmax < ?1 AND uid NOT IN (SELECT uid FROM premium WHERE until > ?2)').bind(start, t - PREMIUM_GRACE),
    // each player's seller list: sellers with a purchase in their range (60 days, 90 with premium), plus the ones they pinned
    // or wrote a note for, minus the ones they removed
    env.DB.prepare(`${LIST_CTE} UPDATE usets SET sellers = y.s FROM y WHERE usets.uid = y.uid`).bind(start, start90, t),
    env.DB.prepare(`${LIST_CTE} DELETE FROM usets WHERE uid NOT IN (SELECT uid FROM y)`).bind(start, start90, t),
    env.DB.prepare('DELETE FROM tops WHERE NOT EXISTS (SELECT 1 FROM usets u, json_each(u.sellers) j WHERE u.uid = tops.uid AND j.value = tops.seller)'),
    // (a seller someone pinned, wrote a note for or removed keeps its row, so its name stays: removed sellers are on nobody's list)
    env.DB.prepare('DELETE FROM status WHERE id NOT IN (SELECT j.value FROM usets u, json_each(u.sellers) j) AND id NOT IN (SELECT seller FROM keeps)'),
    env.DB.prepare('DELETE FROM admin_log WHERE t < ?1').bind(now() - 365 * 86400),
    env.DB.prepare('DELETE FROM pbatches WHERE tmax < ?1').bind(start90),
    env.DB.prepare("DELETE FROM meta WHERE k LIKE 'lock:%' AND json_extract(v, '$.until') < ?1").bind(now()),
    metaSet(env, 'pruned', day)
  ]);
  console.log('prune: bundles', r[0].meta.changes + r[6].meta.changes, 'players', r[2].meta.changes, 'tops', r[3].meta.changes, 'sellers', r[4].meta.changes);
}

/* ---------- sign in ---------- */
async function signedIn(req, env) {
  const token = bearer(req.headers.get('Authorization'));
  if (!token) return null;
  const row = await env.DB.prepare(`SELECT s.uid, u.name, COALESCE(p.until, 0) AS pu FROM sessions s JOIN users u ON u.uid = s.uid
      LEFT JOIN premium p ON p.uid = s.uid WHERE s.hash = ?1 AND s.created > ?2`)
    .bind(await sha256hex(token), now() - SESSION_DAYS * 86400).first();
  return row ? { uid: row.uid, name: row.name, premiumUntil: row.uid === ownerUid(env) ? OWNER_UNTIL : row.pu } : null;
}
// The key is used for one call (who owns it?) and is never stored.
async function login(req, env) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const key = body && String(body.key || '').trim();
  if (!looksLikeKey(key)) return json({ error: 'That does not look like a Torn API key (16 letters and numbers).' }, 400);
  const r = await torn(env, '/user/basic', key);
  if (r.rate) return json({ error: 'Torn says too many requests for this key. Try again in a minute.' }, 429);
  if (r.fatal) return json({ error: r.code === 2 ? 'Torn says this key is incorrect.' : r.fatal }, 401);
  const p = r.data && (r.data.profile || r.data);
  const uid = p && Number(p.id || p.player_id);
  if (!(uid > 0)) return json({ error: 'Torn did not say who owns this key. Try again.' }, 502);
  const token = newToken(), t = now(), ps = await premiumSettings(env);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (uid, name, created) VALUES (?1, ?2, ?3) ON CONFLICT(uid) DO UPDATE SET name = excluded.name').bind(uid, p.name || null, t),
    env.DB.prepare('INSERT INTO sessions (hash, uid, created) VALUES (?1, ?2, ?3)').bind(await sha256hex(token), uid, t),
    // the free trial, once per Torn account (on top of premium someone already paid for or was given)
    env.DB.prepare(`INSERT INTO premium (uid, until, trial_at, updated) VALUES (?1, ?2 + ?3, ?2, ?2)
        ON CONFLICT(uid) DO UPDATE SET until = MAX(premium.until, ?2) + ?3, trial_at = ?2, updated = ?2 WHERE premium.trial_at = 0`).bind(uid, t, ps.trialDays * 86400),
    ...(uid === ownerUid(env) ? [ownerForever(env)] : []) // (the owner: premium for good)
  ]);
  return json({ token, uid, name: p.name || null });
}

/* ---------- the user's settings ---------- */
// lookback: how many days back the page and the userscript look for purchases: 60, or 90 with premium.
const settingsFor = me => ({ lookback: lookbackFor(me) });

/* ---------- the user's data ---------- */
// Raw purchases [ts, seller, items, cost_each, cost_total, log id] plus Torn's item list; the browser adds them up.
// `after`: only bundles stored after that one (an open page fetches just the new ones). `last` says where to carry on.
async function getData(env, me, after) {
  const t = now();
  const [b, items, u, tp, kp, , pr, own, pset] = await env.DB.batch([
    env.DB.prepare('SELECT seq, data FROM pbatches WHERE uid = ?1 AND seq > ?2 AND tmax >= ?3 ORDER BY seq').bind(me.uid, after, startFor(me)),
    env.DB.prepare("SELECT v FROM meta WHERE k IN (?1, 'items') ORDER BY k = 'items' LIMIT 1").bind('items:' + me.uid), env.DB.prepare('SELECT last_upload AS v FROM users WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT seller FROM tops WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT k.seller, k.pin, k.note, k.hide, s.name FROM keeps k LEFT JOIN status s ON s.id = k.seller WHERE k.uid = ?1').bind(me.uid),
    env.DB.prepare('UPDATE users SET last_seen = ?2 WHERE uid = ?1 AND last_seen < ?2 - 3600').bind(me.uid, t),
    env.DB.prepare('SELECT until, trial_at FROM premium WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT name AS v FROM users WHERE uid = ?1').bind(ownerUid(env)),
    metaGet(env, 'premium')
  ]);
  let ps = {}; try { ps = JSON.parse(firstV(pset) || '{}'); } catch (e) { /* defaults */ }
  ps = Object.assign({}, PREMIUM_DEFAULTS, ps);
  const P = pr.results[0] || { until: 0, trial_at: 0 };
  if (isOwner(env, me) && P.until < OWNER_UNTIL) { await ownerForever(env).run(); P.until = OWNER_UNTIL; } // the owner: always premium
  // your premium: until when, whether that is (still) only the free trial, and how to get more (send the owner a Xanax)
  const premium = { until: P.until, trialEnds: P.trial_at ? P.trial_at + ps.trialDays * 86400 : 0, daysPerXanax: ps.daysPerXanax,
    days: PREMIUM_DAYS, freeDays: HISTORY_DAYS, ownerId: ownerUid(env), ownerName: firstV(own) || null, ...(isOwner(env, me) ? { forever: true } : {}) };
  const who = isOwner(env, me) ? Object.assign({}, me, { owner: true }) : me; // (only the site owner gets the owner dashboard button)
  const parts = b.results.map(r => inner(r.data)).filter(Boolean);
  const last = b.results.length ? b.results[b.results.length - 1].seq : after;
  return rawJson(`{"me":${JSON.stringify(who)},"purchases":[${parts.join(',')}],"items":${firstV(items) || '{}'},` +
    `"settings":${JSON.stringify(settingsFor(me))},"premium":${JSON.stringify(premium)},"tops":${JSON.stringify(tp.results.map(r => r.seller))},` +
    `"keeps":${JSON.stringify(kp.results.map(r => [r.seller, r.pin, r.note, r.hide, r.name && r.name !== '(not found)' ? r.name : null]))},` +
    `"last":${Number(last) || 0},"lastUpload":${Number(firstV(u)) || 0},"now":${now()}}`);
}
// Only this user's sellers. First load (since = 0): walk the player's seller list once. Later polls: find the few rows
// changed since `since` through the u index first, then keep the player's own (doing it the other way round reads the
// whole seller list on every poll: 12,000 rows for a player with 4,000 sellers).
const POLL_MAX = 5000;
async function getStatus(env, me, since) {
  const others = [env.DB.prepare('SELECT last_upload AS v FROM users WHERE uid = ?1').bind(me.uid)];
  let rowsJson, rest, until = 0;
  if (!since) {
    const [rows] = await env.DB.batch([env.DB.prepare(`SELECT json_group_array(json_array(id, IIF(unc, NULL, is_open), IIF(unc, NULL, has_bazaar),
          IIF(unc, 0, missing), IIF(unc, 0, t), name, name_t)) AS v
        FROM (SELECT s.*, ${UNCONFIRMED} AS unc FROM json_each((SELECT sellers FROM usets WHERE uid = ?1)) j JOIN status s ON s.id = j.value WHERE s.u > 0)`).bind(me.uid)]);
    rowsJson = firstV(rows) || '[]';
    rest = await env.DB.batch(others);
  } else {
    const res = await env.DB.batch([
      env.DB.prepare('SELECT id, is_open, has_bazaar, missing, t, name, name_t, neg FROM status INDEXED BY status_u WHERE u >= ?1 ORDER BY u LIMIT ?2').bind(since, POLL_MAX),
      env.DB.prepare('SELECT sellers FROM usets WHERE uid = ?1').bind(me.uid), ...others]);
    const mine = new Set(JSON.parse((res[1].results[0] && res[1].results[0].sellers) || '[]'));
    rowsJson = JSON.stringify(res[0].results.filter(r => mine.has(r.id)).map(r => unconfirmed(r, me.uid)
      ? [r.id, null, null, 0, 0, r.name, r.name_t] : [r.id, r.is_open, r.has_bazaar, r.missing, r.t, r.name, r.name_t]));
    if (res[0].results.length) until = Math.max(...res[0].results.map(r => Math.max(r.t || 0, r.name_t || 0))); // carry on from here even if none were yours
    rest = res.slice(2);
  }
  const [u] = rest;
  return rawJson(`{"rows":${rowsJson},"until":${until},"error":null,` +
    `"lastUpload":${Number(firstV(u)) || 0},"now":${now()}}`);
}

// Daily counters for one player (uploads, purchases, new sellers, top-100 updates).
async function dayCounter(env, uid) {
  let q = {}; try { q = JSON.parse(firstV(await metaGet(env, 'day:' + uid).run()) || '{}'); } catch (e) { /* start over */ }
  const d = Math.floor(now() / 86400);
  return q.d === d ? q : { d, uploads: 0, purchases: 0, sellers: 0, tops: 0, changes: 0, items: 0, keeps: 0, cks: 0 };
}
const capMsg = what => `Daily limit for one player reached (${what}). The rest is sent automatically after midnight UTC.`;

// Purchases from the userscript: one bundle row per upload. The page skips any purchase it already has (same log id).
async function upload(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  if (Number(req.headers.get('Content-Length') || 0) > 4e6) return json({ error: 'Too large, send smaller chunks' }, 413);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const all = (Array.isArray(body && body.buys) ? body.buys : []).map(validBuy).filter(Boolean);
  if (all.length > 2000) return json({ error: 'At most 2000 purchases per request' }, 413);
  const start = startFor(me), inRange = all.filter(b => b.ts >= start); // older than 60 days (90 with premium): accepted but not kept
  if (!inRange.length) return json({ ok: true, received: all.length, inserted: 0 });
  // Purchases already stored (another tab or device read the same stretch of the log) are left out, so nothing is stored
  // twice; an upload with nothing new writes nothing at all. Only the bundles that can hold them are read.
  const minTs = Math.min(...inRange.map(b => b.ts)), have = new Set();
  const prev = await env.DB.prepare('SELECT data FROM pbatches WHERE uid = ?1 AND tmax >= ?2').bind(me.uid, minTs).all();
  for (const r of prev.results) { let d = []; try { d = JSON.parse(r.data); } catch (e) { /* skip */ } for (const p of d) if (p[0] >= minTs && p[5] != null) have.add(String(p[5])); }
  const buys = inRange.filter(b => !have.has(b.id) && (have.add(b.id), true)); // (also once each within this upload)
  if (!buys.length) return json({ ok: true, received: all.length, inserted: 0, already: inRange.length });
  const q = await dayCounter(env, me.uid);
  const S = JSON.stringify([...new Set(buys.map(b => b.s))]);
  const fresh = (await env.DB.prepare('SELECT COUNT(*) AS n FROM json_each(?1) WHERE value NOT IN (SELECT id FROM status)').bind(S).first()).n; // (a removed seller may count; harmless)
  if (q.uploads + 1 > DAY_CAP.uploads) return json({ error: capMsg('uploads') }, 429);
  if (q.purchases + buys.length > DAY_CAP.purchases) return json({ error: capMsg('purchases') }, 429);
  if (q.sellers + fresh > DAY_CAP.sellers) return json({ error: capMsg('new sellers') }, 429);
  q.uploads++; q.purchases += buys.length; q.sellers += fresh;
  const latest = new Map(); // seller -> newest purchase in this upload
  for (const b of buys) if (!(latest.get(b.s) >= b.ts)) latest.set(b.s, b.ts);
  const st = [
    // bought from a seller you removed, after you removed it: it comes back to your list (you can remove it again)
    env.DB.prepare(`UPDATE keeps SET hide = 0 WHERE uid = ?1 AND hide > 0 AND EXISTS
        (SELECT 1 FROM json_each(?2) j WHERE json_extract(j.value, '$[0]') = keeps.seller AND json_extract(j.value, '$[1]') > keeps.hide)`)
      .bind(me.uid, JSON.stringify([...latest])),
    env.DB.prepare('DELETE FROM keeps WHERE uid = ?1 AND hide = 0 AND pin = 0 AND note = 0').bind(me.uid)
  ];
  st.push(
    env.DB.prepare('INSERT INTO pbatches (uid, n, data, tmax) VALUES (?1, ?2, ?3, ?4)')
      .bind(me.uid, buys.length, JSON.stringify(buys.map(b => [b.ts, b.s, b.it, b.ce, b.ct, b.id])), Math.max(...buys.map(b => b.ts))),
    env.DB.prepare(`INSERT INTO usets (uid, sellers) SELECT ?1, json_group_array(value) FROM json_each(?2) WHERE value NOT IN ${HIDDEN}
        ON CONFLICT(uid) DO UPDATE SET sellers =
        (SELECT json_group_array(value) FROM (SELECT value FROM json_each(usets.sellers) UNION SELECT value FROM json_each(excluded.sellers)))`).bind(me.uid, S),
    env.DB.prepare(`INSERT OR IGNORE INTO status (id) SELECT value FROM json_each(?2) WHERE value NOT IN ${HIDDEN}`).bind(me.uid, S),
    // bought from a seller after they were seen without a bazaar: they have one again (shown, and checked like any other)
    env.DB.prepare(`UPDATE status SET has_bazaar = 1, t = ?3, u = ?3, neg = '[]' WHERE has_bazaar = 0 AND missing = 0 AND EXISTS
        (SELECT 1 FROM json_each(?2) j WHERE json_extract(j.value, '$[0]') = status.id AND json_extract(j.value, '$[1]') > status.t)`)
      .bind(me.uid, JSON.stringify([...latest]), now()));
  st.push(env.DB.prepare('UPDATE users SET last_upload = ?2 WHERE uid = ?1').bind(me.uid, now()), metaSet(env, 'day:' + me.uid, JSON.stringify(q)));
  await env.DB.batch(st);
  return json({ ok: true, received: all.length, inserted: buys.length, already: inRange.length - buys.length });
}
// Your page works out your top 100 sellers and sends it here; only the differences are written.
// Your 🧭 userscript checks these bazaars more often.
async function putTops(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const ids = Array.isArray(body && body.ids) && body.ids.length === 0 ? [] : validIds(body && body.ids, TOP_TIER);
  if (!ids) return json({ error: `ids must be up to ${TOP_TIER} player ids` }, 400);
  const q = await dayCounter(env, me.uid);
  if (q.tops + 1 > DAY_CAP.tops) return json({ error: capMsg('top-100 updates') }, 429);
  const [cur, mine] = await env.DB.batch([
    env.DB.prepare('SELECT seller FROM tops WHERE uid = ?1').bind(me.uid),
    env.DB.prepare(`SELECT value AS seller FROM json_each(?2) WHERE value IN ${MY_SELLERS}`).bind(me.uid, JSON.stringify(ids))
  ]);
  const want = new Set(mine.results.map(r => r.seller)), have = new Set(cur.results.map(r => r.seller));
  const add = [...want].filter(x => !have.has(x)), del = [...have].filter(x => !want.has(x));
  if (!add.length && !del.length) return json({ ok: true, changed: 0 });
  q.tops++;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tops WHERE uid = ?1 AND seller IN (SELECT value FROM json_each(?2))').bind(me.uid, JSON.stringify(del)),
    env.DB.prepare('INSERT OR IGNORE INTO tops (uid, seller) SELECT ?1, value FROM json_each(?2)').bind(me.uid, JSON.stringify(add)),
    metaSet(env, 'day:' + me.uid, JSON.stringify(q))
  ]);
  return json({ ok: true, changed: add.length + del.length });
}
// Deletes everything stored for this user. Their sellers stay in the shared bazaar list (public info) but drop out of the top tier.
// Their premium end date (and Xanax payments) stay, so they keep time they paid for and the free trial isn't given twice.
// Everything about the player goes (the Xanax they sent: payments lose who sent them; the owner's dashboard log loses who it
// was about), except two things in `premium`: when their premium ends, if it hasn't yet (they can come back and use it until
// it runs out, or add to it), and trial_at ("this Torn account already had its free trial", so it isn't given twice).
async function forget(env, me) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM premium WHERE uid = ?1 AND trial_at = 0 AND until <= ?2').bind(me.uid, t),
    env.DB.prepare('UPDATE premium SET until = CASE WHEN until > ?2 THEN until ELSE 0 END, note = NULL, updated = ?2 WHERE uid = ?1').bind(me.uid, t),
    env.DB.prepare('UPDATE payments SET sender = NULL WHERE sender = ?1').bind(me.uid),
    env.DB.prepare("UPDATE payments SET uid = NULL, status = 'deleted' WHERE uid = ?1").bind(me.uid),
    env.DB.prepare('UPDATE admin_log SET target = NULL, detail = NULL WHERE target = ?1').bind(me.uid),
    env.DB.prepare('UPDATE status SET neg = (SELECT json_group_array(value) FROM json_each(status.neg) WHERE value IS NOT ?1) WHERE EXISTS (SELECT 1 FROM json_each(status.neg) WHERE value = ?1)').bind(me.uid),
    env.DB.prepare('DELETE FROM pbatches WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('DELETE FROM usets WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('DELETE FROM tops WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('DELETE FROM keeps WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('DELETE FROM sessions WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('DELETE FROM users WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('DELETE FROM meta WHERE k IN (?1, ?2)').bind('day:' + me.uid, 'items:' + me.uid)
  ]);
  return json({ ok: true });
}

/* ---------- pins, notes and removed sellers ---------- */
// items: [[seller, pin, note, hide]] with 0 or 1 (null or missing = leave as it is). pin / note: the seller stays on your list
// for good. hide: you removed it (it leaves your list and top 100 at once and is not checked; the time is kept, and a purchase
// made after it brings the seller back); removing also unpins it, and hide = 0 restores it. Only what changed is written; a seller with none of the three
// is removed from keeps. A seller not on your list yet (e.g. a note kept on your device for a seller that dropped off) is
// added back, so it is checked again.
async function postKeep(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const raw = body && body.items;
  if (!Array.isArray(raw) || raw.length > 200) return json({ error: 'items must be up to 200 [seller, pin, note, hide]' }, 400);
  const flag = v => (v === null || v === undefined ? null : v === 1 || v === true ? 1 : v === 0 || v === false ? 0 : undefined);
  const items = [];
  for (const r of raw) {
    const ok = Array.isArray(r) && /^\d{1,10}$/.test(String(r[0])) && Number(r[0]) > 0 && [r[1], r[2], r[3]].every(v => flag(v) !== undefined);
    if (!ok) return json({ error: 'Bad item: ' + JSON.stringify(r).slice(0, 60) }, 400);
    items.push([Number(r[0]), flag(r[1]), flag(r[2]), flag(r[3])]);
  }
  const [cur, set] = await env.DB.batch([
    env.DB.prepare('SELECT seller, pin, note, hide FROM keeps WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT sellers AS v FROM usets WHERE uid = ?1').bind(me.uid)
  ]);
  const have = new Map(cur.results.map(r => [r.seller, { pin: r.pin, note: r.note, hide: r.hide }]));
  const mine = new Set(JSON.parse(firstV(set) || '[]'));
  const ups = new Map(), dels = new Set(), add = new Set(), gone = new Set();
  const pick = (v, o) => (v === null ? o : v);
  for (const [id, pin, note, hide] of items) {
    const o = have.get(id) || { pin: 0, note: 0, hide: 0 };
    const n = { pin: pick(pin, o.pin), note: pick(note, o.note), hide: hide === null ? o.hide : hide ? (o.hide || now()) : 0 };
    if (n.hide && !o.hide) n.pin = 0; // removing unpins (hide = when it was removed)
    if (n.pin === o.pin && n.note === o.note && n.hide === o.hide) continue;
    if (!n.pin && !n.note && !n.hide) { have.delete(id); ups.delete(id); dels.add(id); }
    else { have.set(id, n); ups.set(id, [id, n.pin, n.note, n.hide]); dels.delete(id); }
    if (n.hide) { gone.add(id); add.delete(id); }
    else { gone.delete(id); if (!mine.has(id) && (n.pin || n.note || o.hide)) add.add(id); } // restored, or kept but not listed
  }
  const list = () => [...have.entries()].map(([id, k]) => [id, k.pin, k.note, k.hide]);
  if (!ups.size && !dels.size) return json({ ok: true, changed: 0, keeps: list() });
  if (have.size > KEEP_MAX) return json({ error: `At most ${KEEP_MAX.toLocaleString('en-US')} pinned, noted or removed sellers` }, 400);
  const q = await dayCounter(env, me.uid);
  const n = ups.size + dels.size;
  if ((q.keeps || 0) + n > DAY_CAP.keeps) return json({ error: capMsg('pins, notes and removals') }, 429);
  q.keeps = (q.keeps || 0) + n;
  const st = [];
  if (ups.size) st.push(env.DB.prepare(`INSERT INTO keeps (uid, seller, pin, note, hide)
      SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?2) WHERE 1
      ON CONFLICT(uid, seller) DO UPDATE SET pin = excluded.pin, note = excluded.note, hide = excluded.hide`).bind(me.uid, JSON.stringify([...ups.values()])));
  if (dels.size) st.push(env.DB.prepare('DELETE FROM keeps WHERE uid = ?1 AND seller IN (SELECT value FROM json_each(?2))').bind(me.uid, JSON.stringify([...dels])));
  if (gone.size) {
    const G = JSON.stringify([...gone]);
    st.push(env.DB.prepare('UPDATE usets SET sellers = (SELECT json_group_array(value) FROM json_each(usets.sellers) WHERE value NOT IN (SELECT value FROM json_each(?2))) WHERE uid = ?1').bind(me.uid, G),
      env.DB.prepare('DELETE FROM tops WHERE uid = ?1 AND seller IN (SELECT value FROM json_each(?2))').bind(me.uid, G));
  }
  if (add.size) {
    const A = JSON.stringify([...add]);
    st.push(env.DB.prepare(`INSERT INTO usets (uid, sellers) VALUES (?1, ?2) ON CONFLICT(uid) DO UPDATE SET sellers =
        (SELECT json_group_array(value) FROM (SELECT value FROM json_each(usets.sellers) UNION SELECT value FROM json_each(excluded.sellers)))`).bind(me.uid, A),
      env.DB.prepare('INSERT OR IGNORE INTO status (id) SELECT value FROM json_each(?1)').bind(A));
  }
  st.push(metaSet(env, 'day:' + me.uid, JSON.stringify(q)));
  await env.DB.batch(st);
  return json({ ok: true, changed: n, added: [...add], keeps: list() });
}

/* ---------- what the 🧭 userscript checks with the player's own key ---------- */
// The player's sellers (and top 100) so their userscript knows which bazaars to check.
async function getSellers(env, me) {
  const [set, tp] = await env.DB.batch([
    env.DB.prepare('SELECT sellers AS v FROM usets WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT seller FROM tops WHERE uid = ?1').bind(me.uid)
  ]);
  return rawJson(`{"sellers":${firstV(set) || '[]'},"tops":${JSON.stringify(tp.results.map(r => r.seller))}}`);
}
// Results of bazaar checks done by the player's userscript: [[id, is_open, has_bazaar, missing]] and names [[id, name, missing]].
// Only for sellers in that player's own list; only real changes are written; changes are capped per player per day.
async function postBazaar(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const trusted = body && body.p === 2; // userscript 0.5.10+: "no bazaar" / "no such player" only when Torn really said so
  const results = (Array.isArray(body && body.results) ? body.results : []).slice(0, 100).map(r => validResult(r)).filter(Boolean)
    .filter(r => trusted || (r[2] && !r[3]));
  const names = (Array.isArray(body && body.names) ? body.names : []).slice(0, 100)
    .filter(n => Array.isArray(n) && /^\d{1,10}$/.test(String(n[0])) && typeof n[1] === 'string' && n[1].length <= 40)
    .map(n => [Number(n[0]), n[1], n[2] ? 1 : 0]);
  const ids = [...new Set(results.map(r => r[0]).concat(names.map(n => n[0])))];
  if (!ids.length) return json({ ok: true, changed: 0, needName: [] });
  const [set, rows] = await env.DB.batch([
    env.DB.prepare('SELECT sellers AS v FROM usets WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT id, is_open, has_bazaar, missing, name, name_t FROM status WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids))
  ]);
  const mine = new Set(JSON.parse(firstV(set) || '[]'));
  const old = new Map(rows.results.filter(r => mine.has(r.id)).map(r => [r.id, r]));
  const t = now();
  const out = {
    bazaar: results.filter(r => old.has(r[0])).map(r => [r[0], r[1], r[2], r[3], t]),
    names: names.filter(n => { const o = old.get(n[0]); return o && (!o.name_t || o.name === '(not found)' || (o.name !== n[1] && t - o.name_t > 7 * 86400)); }).map(n => [n[0], n[1], n[2], t])
  };
  const st = saveStatements(env, out, old, me.uid);
  const changes = out.changed.length + out.names.length;
  const named = new Set(names.map(n => n[0]));
  const needName = results.map(r => r[0]).filter(id => old.has(id) && (!old.get(id).name_t || old.get(id).name === '(not found)') && !named.has(id) && results.find(r => r[0] === id)[3] !== 1);
  const checked = out.bazaar.map(r => r[0]);
  if (changes || checked.length) {
    const q = await dayCounter(env, me.uid);
    if ((q.changes || 0) + changes > DAY_CAP.changes) return json({ error: capMsg('bazaar changes'), changed: 0, needName }, 429);
    q.changes = (q.changes || 0) + changes;
    // when each seller was last checked by anyone: other players' userscripts skip it for a few minutes and use this answer
    if (checked.length && (q.cks || 0) + checked.length <= DAY_CAP.cks) {
      q.cks = (q.cks || 0) + checked.length;
      st.push(env.DB.prepare('UPDATE status SET ck = ?1 WHERE id IN (SELECT value FROM json_each(?2)) AND ck < ?3').bind(t, JSON.stringify(checked), t - CK_EVERY));
    }
    if (st.length) await env.DB.batch(st.concat(metaSet(env, 'day:' + me.uid, JSON.stringify(q))));
  }
  return json({ ok: true, checked: out.bazaar.length, changed: changes, needName });
}
// "Has anyone checked these lately?" For each of your sellers someone has checked: [id, is_open, has_bazaar, missing, ck]
// (ck = when, in the site's seconds; `now` too). The userscript skips the ones checked recently enough and uses this answer.
async function postFresh(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const ids = validIds(body && body.ids, 100);
  if (!ids) return json({ error: 'ids must be up to 100 player ids' }, 400);
  const [set, rows] = await env.DB.batch([
    env.DB.prepare('SELECT sellers AS v FROM usets WHERE uid = ?1').bind(me.uid),
    env.DB.prepare('SELECT id, is_open, has_bazaar, missing, ck, neg FROM status WHERE id IN (SELECT value FROM json_each(?1)) AND ck > 0').bind(JSON.stringify(ids))
  ]);
  const mine = new Set(JSON.parse(firstV(set) || '[]'));
  // (a negative answer this player's key hasn't confirmed is left out: their userscript checks that seller itself)
  return json({ now: now(), rows: rows.results.filter(r => mine.has(r.id) && !unconfirmed(r, me.uid)).map(r => [r.id, r.is_open, r.has_bazaar, r.missing, r.ck]) });
}
// One device checks bazaars at a time for each player (a phone and a computer both open would double the calls on the same
// Torn account). `dev` is a random id per open list page; the claim lasts LOCK_SECS and the holder renews it with every batch.
// Taking it is one statement, so two devices can't both get it. {release: true} gives it back.
const LOCK_SECS = 150;
async function postLock(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const dev = String((body && body.dev) || '');
  if (!/^[A-Za-z0-9]{8,40}$/.test(dev)) return json({ error: 'Bad device id' }, 400);
  const k = 'lock:' + me.uid, t = now();
  if (body.release) {
    await env.DB.prepare("DELETE FROM meta WHERE k = ?1 AND json_extract(v, '$.dev') = ?2").bind(k, dev).run();
    return json({ ok: true, mine: false });
  }
  const [, cur] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v
        WHERE json_extract(meta.v, '$.until') < ?3 OR json_extract(meta.v, '$.dev') = ?4`).bind(k, JSON.stringify({ dev, until: t + LOCK_SECS }), t, dev),
    metaGet(env, k)
  ]);
  let v = {}; try { v = JSON.parse(firstV(cur) || '{}'); } catch (e) { /* none */ }
  return json({ ok: true, mine: v.dev === dev, until: Number(v.until) || 0, now: t });
}
// A device finished reading the log up to `upto` (a log entry's time) and sent everything: other devices start from there.
async function postSynced(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const upto = Math.trunc(Number(body && body.upto));
  if (!(upto > 0) || upto > now() + 300) return json({ error: 'Bad time' }, 400);
  await env.DB.prepare('UPDATE users SET synced_to = MAX(synced_to, ?2) WHERE uid = ?1').bind(me.uid, upto).run();
  return json({ ok: true });
}
// Torn's item list (names and types) as fetched by the player's userscript, kept for that player only.
async function postItems(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  if (Number(req.headers.get('Content-Length') || 0) > 2e6) return json({ error: 'Too large' }, 413);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const items = body && body.items;
  const ok = items && typeof items === 'object' && !Array.isArray(items) && Object.keys(items).length >= 100 &&
    Object.entries(items).every(([k, v]) => /^\d{1,6}$/.test(k) && Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string' && v[0].length < 80 && v[1].length < 40);
  if (!ok) return json({ error: 'Bad item list' }, 400);
  const q = await dayCounter(env, me.uid);
  if ((q.items || 0) + 1 > DAY_CAP.items) return json({ error: capMsg('item list updates') }, 429);
  q.items = (q.items || 0) + 1;
  await env.DB.batch([metaSet(env, 'items:' + me.uid, JSON.stringify(items)), metaSet(env, 'day:' + me.uid, JSON.stringify(q))]);
  return json({ ok: true });
}

/* ---------- names of the sellers a player pinned, noted or removed ---------- */
// Removed sellers are on nobody's list, so the daily cleanup used to delete their row and name; the page then showed
// "Player 1234". The userscript (0.5.16+) looks up the missing names (Torn's public player info) and sends them here: only for
// this player's own kept sellers, and only where the site has no name.
async function postKeepNames(req, env, me) {
  if (!isJson(req)) return json({ error: 'JSON body required' }, 415);
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
  const names = (Array.isArray(body && body.names) ? body.names : []).slice(0, 50)
    .filter(n => Array.isArray(n) && /^\d{1,10}$/.test(String(n[0])) && typeof n[1] === 'string' && n[1].trim() && n[1].length <= 40)
    .map(n => [Number(n[0]), n[1].trim()]);
  if (!names.length) return json({ ok: true, saved: 0 });
  const q = await dayCounter(env, me.uid);
  if ((q.changes || 0) + names.length > DAY_CAP.changes) return json({ error: capMsg('bazaar changes') }, 429);
  q.changes = (q.changes || 0) + names.length;
  const t = now();
  const [r] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO status (id, name, name_t, u)
        SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), ?3, ?3 FROM json_each(?2) j
        WHERE json_extract(j.value, '$[0]') IN (SELECT seller FROM keeps WHERE uid = ?1) AND true
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, name_t = excluded.name_t
        WHERE status.name IS NULL OR status.name = '(not found)'`).bind(me.uid, JSON.stringify(names), t),
    metaSet(env, 'day:' + me.uid, JSON.stringify(q))
  ]);
  return json({ ok: true, saved: r.meta.changes || 0 });
}

/* ---------- the owner dashboard (only the site owner's Torn id) ---------- */
// The owner is the player with this Torn id (OWNER_UID in the Worker's settings can change it, e.g. for tests). The page shows
// the dashboard button only when /api/data says `owner: true`, and every /api/admin/* call checks it again here.
const OWNER_UID = 4500811;
const ownerUid = env => Number(env && env.OWNER_UID) || OWNER_UID;
const isOwner = (env, me) => !!me && Number(me.uid) === ownerUid(env);
// The owner always has premium: their `premium` row is kept at 1 Jan 2100 (at sign-in, when their list loads, and by the hourly
// housekeeping), so everything that asks the table (history kept, the 3 months read) treats them as premium. Taking it off
// in the dashboard is undone at the next of those.
const OWNER_UNTIL = 4102444800;
const ownerForever = env => env.DB.prepare(`INSERT INTO premium (uid, until, updated) VALUES (?1, ?2, ?3)
    ON CONFLICT(uid) DO UPDATE SET until = ?2, updated = ?3 WHERE premium.until < ?2`).bind(ownerUid(env), OWNER_UNTIL, now());
const PREMIUM_DEFAULTS = { trialDays: 14, daysPerXanax: 14 }; // 1 Xanax = 2 weeks
const XANAX = 206; // Torn's item id
const PAY_MESSAGE = /gilded\s*compass/i; // a Xanax counts only when sent with this in its message
async function premiumSettings(env) {
  let s = {}; try { s = JSON.parse(firstV(await metaGet(env, 'premium').run()) || '{}'); } catch (e) { /* defaults */ }
  return Object.assign({}, PREMIUM_DEFAULTS, s);
}
const adminLog = (env, me, target, action, detail) => env.DB.prepare('INSERT INTO admin_log (t, actor, target, action, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
  .bind(now(), me.uid, target == null ? null : target, action, detail == null ? null : String(detail).slice(0, 300));
async function admin(req, env, url, p, m, me) {
  const t = now(), dayStart = t - (t % 86400);
  if (p === '/api/admin/overview' && m === 'GET') {
    const [u, b, s, days, prem] = await env.DB.batch([
      env.DB.prepare(`SELECT COUNT(*) AS players, COALESCE(SUM(created >= ?1), 0) AS new7, COALESCE(SUM(last_seen >= ?2), 0) AS today,
          COALESCE(SUM(last_seen >= ?1), 0) AS week, (SELECT COUNT(*) FROM premium WHERE until > ?3 AND uid != ?5) AS premium,
          (SELECT COUNT(*) FROM premium pr WHERE pr.until > ?3 AND pr.uid != ?5 AND (pr.trial_at = 0 OR pr.until > pr.trial_at + ?4 OR EXISTS (SELECT 1 FROM payments pay WHERE pay.uid = pr.uid AND pay.status = 'credited'))) AS paid,
          (SELECT COALESCE(SUM(qty), 0) FROM payments WHERE status = 'credited' AND t >= ?1) AS xanaxWeek FROM users`).bind(t - 7 * 86400, dayStart, t, (await premiumSettings(env)).trialDays * 86400 + 60, ownerUid(env)),
      env.DB.prepare('SELECT COUNT(*) AS bundles, COALESCE(SUM(n), 0) AS purchases, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM pbatches'),
      env.DB.prepare('SELECT COUNT(*) AS sellers, COALESCE(SUM(ck >= ?1), 0) AS checkedToday, COALESCE(SUM(has_bazaar = 1 AND missing = 0 AND is_open = 1), 0) AS open FROM status').bind(dayStart),
      env.DB.prepare("SELECT substr(m.k, 5) AS uid, m.v, u.name FROM meta m LEFT JOIN users u ON u.uid = CAST(substr(m.k, 5) AS INTEGER) WHERE m.k LIKE 'day:%'"),
      metaGet(env, 'premium')
    ]);
    const d = Math.floor(t / 86400), busy = [];
    for (const r of days.results) {
      let q = {}; try { q = JSON.parse(r.v || '{}'); } catch (e) { continue; }
      if (q.d !== d) continue;
      busy.push({ uid: Number(r.uid), name: r.name || null, uploads: q.uploads || 0, purchases: q.purchases || 0, checks: q.cks || 0, changes: q.changes || 0 });
    }
    busy.sort((a, b) => (b.checks + b.changes + b.purchases) - (a.checks + a.changes + a.purchases));
    let ps = {}; try { ps = JSON.parse(firstV(prem) || '{}'); } catch (e) { /* defaults */ }
    return json({ now: t, players: u.results[0], data: b.results[0], sellers: s.results[0], busiest: busy.slice(0, 10), caps: DAY_CAP,
      premium: Object.assign({}, PREMIUM_DEFAULTS, ps) });
  }
  if (p === '/api/admin/players' && m === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 40), off = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const SORTS = { seen: 'u.last_seen DESC', joined: 'u.created DESC', purchases: 'purchases DESC', premium: 'premium_until DESC', name: 'u.name COLLATE NOCASE' };
    const order = SORTS[url.searchParams.get('sort')] || SORTS.seen;
    const like = '%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%';
    const where = `(?1 = '' OR u.name LIKE ?2 ESCAPE '\\' OR CAST(u.uid AS TEXT) = ?1)`;
    const [rows, n] = await env.DB.batch([
      env.DB.prepare(`SELECT u.uid, u.name, u.created, u.last_upload, u.last_seen, COALESCE(pr.until, 0) AS premium_until, pr.note AS premium_note,
          COALESCE(pr.trial_at, 0) AS trial_at, (SELECT COALESCE(SUM(qty), 0) FROM payments pay WHERE pay.uid = u.uid AND pay.status = 'credited') AS xanax,
          (SELECT COALESCE(SUM(pb.n), 0) FROM pbatches pb WHERE pb.uid = u.uid) AS purchases,
          (SELECT json_array_length(us.sellers) FROM usets us WHERE us.uid = u.uid) AS sellers
        FROM users u LEFT JOIN premium pr ON pr.uid = u.uid WHERE ${where} ORDER BY ${order}, u.uid LIMIT 50 OFFSET ?3`).bind(q, like, off),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`).bind(q, like)
    ]);
    return json({ now: t, total: n.results[0].n, offset: off, rows: rows.results, trialDays: (await premiumSettings(env)).trialDays });
  }
  if (p === '/api/admin/premium' && m === 'POST') {
    let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
    const uid = Number(body && body.uid);
    if (!(uid > 0)) return json({ error: 'uid required' }, 400);
    const row = await env.DB.prepare('SELECT u.name, p.until, p.note FROM (SELECT ?1 AS uid) x LEFT JOIN users u ON u.uid = x.uid LEFT JOIN premium p ON p.uid = x.uid').bind(uid).first();
    const cur = { uid, name: row && row.name, premium_until: (row && row.until) || 0, premium_note: (row && row.note) || null };
    let until = cur.premium_until, what;
    if (body.remove) { until = 0; what = 'removed premium'; }
    else if (body.until != null) {
      until = Math.trunc(Number(body.until));
      if (!(until >= 0 && until < t + 20 * 365 * 86400)) return json({ error: 'Bad date' }, 400);
      what = 'set premium until ' + new Date(until * 1000).toISOString().slice(0, 10);
    } else if (body.days != null) {
      const days = Math.trunc(Number(body.days));
      if (!(Math.abs(days) >= 1 && Math.abs(days) <= 3650)) return json({ error: 'days must be 1 to 3650 (or -1 to -3650)' }, 400);
      until = Math.max(0, (days > 0 ? Math.max(t, cur.premium_until) : cur.premium_until) + days * 86400);
      if (until <= t) until = 0;
      what = (days > 0 ? 'added ' : 'took off ') + Math.abs(days) + ' day' + (Math.abs(days) === 1 ? '' : 's') + ' of premium';
    }
    const note = body.note === undefined ? cur.premium_note : String(body.note || '').trim().slice(0, 200) || null;
    if (!what && note === cur.premium_note) return json({ error: 'Nothing to change' }, 400);
    if (!what) what = 'changed the note';
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO premium (uid, until, note, updated) VALUES (?1, ?2, ?3, ?4)
          ON CONFLICT(uid) DO UPDATE SET until = excluded.until, note = excluded.note, updated = excluded.updated`).bind(uid, until, note, t),
      adminLog(env, me, uid, what, note && note !== cur.premium_note ? 'note: ' + note : null)
    ]);
    return json({ ok: true, row: { uid, name: cur.name, premium_until: until, premium_note: note } });
  }
  if (p === '/api/admin/settings' && m === 'GET') return json(await premiumSettings(env));
  if (p === '/api/admin/settings' && m === 'POST') {
    let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
    const trialDays = Math.trunc(Number(body && body.trialDays)), daysPerXanax = Math.trunc(Number(body && body.daysPerXanax));
    if (!(trialDays >= 0 && trialDays <= 60) || !(daysPerXanax >= 1 && daysPerXanax <= 365)) return json({ error: 'Trial: 0 to 60 days; days per Xanax: 1 to 365' }, 400);
    const v = { trialDays, daysPerXanax };
    await env.DB.batch([metaSet(env, 'premium', JSON.stringify(v)), adminLog(env, me, null, 'changed premium settings', `trial ${trialDays} days, ${daysPerXanax} days per Xanax`)]);
    return json(v);
  }
  // The owner's userscript (0.5.17+) sends the "Item receive" log entries it read since premium launched: {entries: [{id, ts,
  // sender, anonymous, items: [[item, qty]], message}], error}. Each log entry counts once. Only Xanax sent with "Gilded
  // Compass" in the message count (the owner gets Xanax for other things too); the message itself is not kept. From a known
  // sender: daysPerXanax per Xanax onto their premium (on top of any they have). Anonymous: listed for the owner to give by
  // hand. Other items, and Xanax without the message: ignored (counted in the read's `ignored`, so a wrong guess shows up).
  if (p === '/api/admin/payments' && m === 'POST') {
    let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
    const launch = Number(firstV(await metaGet(env, 'premium_launch').run())) || 0, ps = await premiumSettings(env);
    const read = { at: t, error: body && body.error ? String(body.error).slice(0, 200) : null, seen: 0, ignored: 0 };
    const out = { credited: 0, attention: 0, skipped: 0 };
    const entries = (Array.isArray(body && body.entries) ? body.entries : []).slice(0, 200);
    const ids = entries.map(e => String(e && e.id || '')).filter(id => /^[A-Za-z0-9_-]{1,128}$/.test(id));
    const known = new Set(ids.length ? (await env.DB.prepare('SELECT log_id FROM payments WHERE log_id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids)).all()).results.map(r => r.log_id) : []);
    const st = [];
    for (const e of entries) {
      const id = String(e && e.id || ''), ts = Math.trunc(Number(e && e.ts));
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !(ts > 0) || ts < launch || ts > t + 300 || known.has(id)) { out.skipped++; continue; }
      read.seen++;
      const qty = (Array.isArray(e.items) ? e.items : []).reduce((n, it) => n + (Array.isArray(it) && Number(it[0]) === XANAX && Number(it[1]) > 0 ? Math.trunc(Number(it[1])) : 0), 0);
      if (!qty) { out.skipped++; continue; } // not a Xanax
      if (!PAY_MESSAGE.test(String(e.message || ''))) { out.skipped++; read.ignored += qty; continue; } // not for Gilded Compass
      known.add(id);
      const sender = Number(e.sender);
      if (e.anonymous || !(sender > 0)) {
        st.push(env.DB.prepare("INSERT INTO payments (log_id, t, sender, qty, days, uid, status, at) VALUES (?1, ?2, NULL, ?3, 0, NULL, 'attention', ?4)").bind(id, ts, qty, t));
        out.attention++; continue;
      }
      const days = qty * ps.daysPerXanax;
      st.push(env.DB.prepare("INSERT INTO payments (log_id, t, sender, qty, days, uid, status, at) VALUES (?1, ?2, ?3, ?4, ?5, ?3, 'credited', ?6)").bind(id, ts, sender, qty, days, t),
        env.DB.prepare(`INSERT INTO premium (uid, until, updated) VALUES (?1, ?2 + ?3, ?2)
            ON CONFLICT(uid) DO UPDATE SET until = MAX(premium.until, ?2) + ?3, updated = ?2`).bind(sender, t, days * 86400),
        adminLog(env, me, sender, `${qty} Xanax received: +${days} days of premium`, null));
      out.credited++;
    }
    st.push(metaSet(env, 'payread', JSON.stringify(read)));
    await env.DB.batch(st);
    return json(Object.assign({ ok: true }, out));
  }
  if (p === '/api/admin/payments' && m === 'GET') {
    const [r, rd, ln] = await env.DB.batch([
      env.DB.prepare('SELECT pay.*, u.name AS sender_name, v.name AS uid_name FROM payments pay LEFT JOIN users u ON u.uid = pay.sender LEFT JOIN users v ON v.uid = pay.uid ORDER BY pay.t DESC LIMIT 100'),
      metaGet(env, 'payread'), metaGet(env, 'premium_launch')]);
    let read = null; try { read = JSON.parse(firstV(rd) || 'null'); } catch (e) { /* none yet */ }
    return json({ now: t, rows: r.results, read, launch: Number(firstV(ln)) || 0, daysPerXanax: (await premiumSettings(env)).daysPerXanax });
  }
  // a payment: undo it (its days come off) or give an anonymous one to a player
  if (p === '/api/admin/payment' && m === 'POST') {
    let body; try { body = await req.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400); }
    const pay = await env.DB.prepare('SELECT * FROM payments WHERE log_id = ?1').bind(String(body && body.log_id || '')).first();
    if (!pay) return json({ error: 'No such payment' }, 404);
    if (body.action === 'undo' && pay.status === 'credited') {
      await env.DB.batch([
        env.DB.prepare("UPDATE payments SET status = 'undone' WHERE log_id = ?1").bind(pay.log_id),
        env.DB.prepare('UPDATE premium SET until = MAX(0, until - ?2), updated = ?3 WHERE uid = ?1').bind(pay.uid, pay.days * 86400, t),
        adminLog(env, me, pay.uid, `undid a payment of ${pay.qty} Xanax: -${pay.days} days`, null)]);
      return json({ ok: true });
    }
    const to = Number(body.uid);
    if (body.action === 'credit' && (pay.status === 'attention' || pay.status === 'undone') && to > 0) { // (not one whose player deleted their data)
      const days = pay.qty * (await premiumSettings(env)).daysPerXanax;
      await env.DB.batch([
        env.DB.prepare("UPDATE payments SET status = 'credited', uid = ?2, days = ?3 WHERE log_id = ?1").bind(pay.log_id, to, days),
        env.DB.prepare(`INSERT INTO premium (uid, until, updated) VALUES (?1, ?2 + ?3, ?2)
            ON CONFLICT(uid) DO UPDATE SET until = MAX(premium.until, ?2) + ?3, updated = ?2`).bind(to, t, days * 86400),
        adminLog(env, me, to, `gave a payment of ${pay.qty} Xanax: +${days} days of premium`, null)]);
      return json({ ok: true });
    }
    return json({ error: 'That payment can\'t be changed that way' }, 400);
  }
  if (p === '/api/admin/log' && m === 'GET') {
    const r = await env.DB.prepare('SELECT a.t, a.actor, a.target, u.name AS target_name, a.action, a.detail FROM admin_log a LEFT JOIN users u ON u.uid = a.target ORDER BY a.id DESC LIMIT 100').all();
    return json({ rows: r.results });
  }
  return json({ error: 'Not found' }, 404);
}

// Content-Security-Policy reports (public/_headers, enforced since 2026-12-08): what the policy blocked on a visitor's
// browser. Only logged (Cloudflare dashboard: Worker > Observability > logs, search "csp"), never stored and no database use.
// Addresses lose their ?query and #part (a key or sign-in can't end up in the logs); a repeat is logged once per 10 minutes.
const CSP_SEEN = new Map();
async function cspReport(req) {
  if (Number(req.headers.get('Content-Length') || 0) > 20000) return new Response(null, { status: 413 });
  let body; try { body = JSON.parse((await req.text()).slice(0, 20000)); } catch (e) { return new Response(null, { status: 204 }); }
  const list = Array.isArray(body) ? body.map(r => r && r.body) : [body && body['csp-report']]; // Reporting API, or report-uri
  const bare = u => String(u || '').replace(/[?#].*$/, '').slice(0, 200);
  for (const r of list.filter(x => x && typeof x === 'object').slice(0, 10)) {
    const g = (...ks) => { for (const k of ks) if (r[k] != null && r[k] !== '') return String(r[k]).slice(0, 200); return ''; };
    const line = { directive: g('effective-directive', 'effectiveDirective', 'violated-directive'), blocked: bare(g('blocked-uri', 'blockedURL')),
      page: bare(g('document-uri', 'documentURL')), file: bare(g('source-file', 'sourceFile')), line: g('line-number', 'lineNumber'),
      sample: g('script-sample', 'sample').slice(0, 60), mode: g('disposition') };
    const k = JSON.stringify([line.directive, line.blocked, line.file, line.sample]);
    if (Date.now() - (CSP_SEEN.get(k) || 0) < 600000) continue;
    if (CSP_SEEN.size > 500) CSP_SEEN.clear();
    CSP_SEEN.set(k, Date.now());
    console.log('csp', JSON.stringify(line));
  }
  return new Response(null, { status: 204 });
}

export default {
  // Only /api/* reaches this code; the page itself is served straight from public/.
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (p === '/api/csp-report' && m === 'POST') return cspReport(req); // (no sign-in, no database)
    try { return await handle(req, env, url, p, m); }
    catch (e) {
      console.error('api error', p, e && e.stack || e);
      const msg = String(e && e.message || e);
      const limit = /limit|exceeded|quota/i.test(msg);
      return json({ error: limit ? 'The site\'s database is at a limit right now. Please try again in a few minutes.' : 'Server error: ' + msg.slice(0, 200) }, limit ? 503 : 500);
    }
  },
  async scheduled(event, env) {
    try { await withSchema(env, () => cron(env)); }
    catch (e) { console.error('cron error', e && e.stack || e); }
  }
};

async function handle(req, env, url, p, m) {
  return withSchema(env, async () => {
    await migrate(env); // first, so a sign-in right after an update already uses the new tables
    if (p === '/api/login' && m === 'POST') return login(req.clone(), env);
    const me = await signedIn(req, env);
    if (!me) return json({ error: 'Please sign in' }, 401);
    if (p === '/api/me' && m === 'GET') {
      const c = await env.DB.prepare('SELECT EXISTS (SELECT 1 FROM pbatches WHERE uid = ?1) AS has, (SELECT synced_to FROM users WHERE uid = ?1) AS st').bind(me.uid).first();
      const has = !!(c && c.has); // `purchases` stays for older userscripts: 0 = none, 1 = some
      const own = isOwner(env, me) ? { owner: true, premiumLaunch: Number(firstV(await metaGet(env, 'premium_launch').run())) || 0 } : {};
      return json(Object.assign({}, me, own, { hasPurchases: has, purchases: has ? 1 : 0, settings: settingsFor(me), syncedTo: Number(c && c.st) || 0 }));
    }
    if (p === '/api/data' && m === 'GET') return getData(env, me, Math.max(0, Number(url.searchParams.get('after')) || 0));
    if (p === '/api/status' && m === 'GET') return getStatus(env, me, Math.max(0, Number(url.searchParams.get('since')) || 0));
    if (p === '/api/purchases' && m === 'POST') return upload(req.clone(), env, me);
    if (p === '/api/tops' && m === 'POST') return putTops(req.clone(), env, me);
    if (p === '/api/logout' && m === 'POST') {
      await env.DB.prepare('DELETE FROM sessions WHERE hash = ?1').bind(await sha256hex(bearer(req.headers.get('Authorization')))).run();
      return json({ ok: true });
    }
    if (p === '/api/forget' && m === 'POST') return forget(env, me);
    if (p === '/api/settings' && m === 'GET') return json(settingsFor(me));
    if (p === '/api/settings' && m === 'POST') return json(settingsFor(me)); // nothing to choose (60 days, 90 with premium)
    if (p === '/api/sellers' && m === 'GET') return getSellers(env, me);
    if (p === '/api/bazaar' && m === 'POST') return postBazaar(req.clone(), env, me);
    if (p === '/api/fresh' && m === 'POST') return postFresh(req.clone(), env, me);
    if (p === '/api/lock' && m === 'POST') return postLock(req.clone(), env, me);
    if (p === '/api/synced' && m === 'POST') return postSynced(req.clone(), env, me);
    if (p === '/api/items' && m === 'POST') return postItems(req.clone(), env, me);
    if (p === '/api/keep' && m === 'POST') return postKeep(req.clone(), env, me);
    if (p === '/api/keep-names' && m === 'POST') return postKeepNames(req.clone(), env, me);
    // the owner dashboard: only for the site owner's Torn id; anyone else gets "not found"
    if (p.startsWith('/api/admin/')) return isOwner(env, me) ? admin(req, env, url, p, m, me) : json({ error: 'Not found' }, 404);
    return json({ error: 'Not found' }, 404);
  });
}
