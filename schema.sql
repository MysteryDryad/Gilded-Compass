-- Gilded Compass database (Cloudflare D1), schema v15. The Worker creates these by itself on first use and upgrades
-- older databases automatically (see MIGRATIONS in src/worker.js); this file is a copy for reference.
-- synced_to: the newest log entry a device has finished reading and sending (the player's other devices start from there)
-- last_seen: last opened the list (at most hourly); premium_until / premium_note: unused since v15 (the premium table)
CREATE TABLE IF NOT EXISTS users (uid INTEGER PRIMARY KEY, name TEXT, created INTEGER NOT NULL, last_upload INTEGER NOT NULL DEFAULT 0, synced_to INTEGER NOT NULL DEFAULT 0, premium_until INTEGER NOT NULL DEFAULT 0, premium_note TEXT, last_seen INTEGER NOT NULL DEFAULT 0);
-- premium per player: until = premium ends then; trial_at = when they got the free 2-week trial (once per Torn account).
-- "Delete my data" clears the note and keeps only an end date still to come (premium they can come back to) and trial_at.
CREATE TABLE IF NOT EXISTS premium (uid INTEGER PRIMARY KEY, until INTEGER NOT NULL DEFAULT 0, note TEXT, trial_at INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0);
-- Xanax sent to the site owner, read from the owner's "Item receive" log by the owner's userscript: one row per log entry
-- (status: credited, undone, attention = anonymous / no sender, deleted = the player deleted their data: who is gone);
-- at = when the site took it in. Only Xanax sent with "Gilded Compass" in the message are stored.
CREATE TABLE IF NOT EXISTS payments (log_id TEXT PRIMARY KEY, t INTEGER NOT NULL, sender INTEGER, qty INTEGER NOT NULL DEFAULT 0, days INTEGER NOT NULL DEFAULT 0, uid INTEGER, status TEXT NOT NULL, at INTEGER NOT NULL);
-- what the site owner changed in the owner dashboard
CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY, t INTEGER NOT NULL, actor INTEGER NOT NULL, target INTEGER, action TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, uid INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid);
-- one row per upload: data = JSON [[ts, seller, [[item, qty]], cost_each, cost_total, log id], ...]; tmax = newest ts in it
-- (purchases are kept for 60 days, 90 with premium and for 30 days after it ends: a bundle is deleted once its newest purchase is older than that)
CREATE TABLE IF NOT EXISTS pbatches (seq INTEGER PRIMARY KEY, uid INTEGER NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL, tmax INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS pbatches_uid ON pbatches(uid);
-- one row per player: JSON list of the sellers they bought from in the last 60 days (90 with premium; rebuilt daily)
CREATE TABLE IF NOT EXISTS usets (uid INTEGER PRIMARY KEY, sellers TEXT NOT NULL);
-- each player's top 100 (sent by their page); their userscript checks these more often
CREATE TABLE IF NOT EXISTS tops (uid INTEGER NOT NULL, seller INTEGER NOT NULL, PRIMARY KEY (uid, seller)) WITHOUT ROWID;
-- shared, public Torn info (checked by the players' userscripts with their own keys): one row per seller;
-- u = when anything about it last changed; ck = when any player last checked it (written at most every 2.5 minutes). top and kind are left over from the old site cron (unused).
-- neg = the players whose own key confirmed a "no bazaar" / "gone" / "private" answer (JSON uids; "*" = everyone, from before v13): anyone
-- else sees that seller as not checked yet, and their key checks it once.
CREATE TABLE IF NOT EXISTS status (id INTEGER PRIMARY KEY, is_open INTEGER, has_bazaar INTEGER, missing INTEGER NOT NULL DEFAULT 0, t INTEGER NOT NULL DEFAULT 0, top INTEGER NOT NULL DEFAULT 0, kind INTEGER NOT NULL DEFAULT 2, name TEXT, name_t INTEGER NOT NULL DEFAULT 0, u INTEGER NOT NULL DEFAULT 0, ck INTEGER NOT NULL DEFAULT 0, neg TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS status_u ON status(u);
-- per player and seller: pinned / has a note (only that a note exists; the text stays on their device) = never dropped;
-- hide = when the player removed it (0 = not removed): off their list until they buy from it again or restore it
CREATE TABLE IF NOT EXISTS keeps (uid INTEGER NOT NULL, seller INTEGER NOT NULL, pin INTEGER NOT NULL DEFAULT 0, note INTEGER NOT NULL DEFAULT 0, hide INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (uid, seller)) WITHOUT ROWID;
-- meta: schemaV; premium = settings JSON {trialDays, daysPerXanax}; premium_launch = Xanax count from then; payread = the owner's last log read
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
