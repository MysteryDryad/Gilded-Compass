# Gilded Compass: handoff

A Torn seller directory (based on the "Torn Seller Directory" build brief) for **any player**: install the userscript, put your own Torn key in it, see only your own bazaar purchases.
**The site only works together with the 🧭 userscript**: it reads your log *and* checks your sellers' bazaars with your own key. The site itself never calls Torn except once at sign-in.
Our own design (not a copy of the original table): Compass cards, gold seals, item icons, the regulars strip, notes per seller, navy/gold theme (light follows the device).
Tests: `node test.js` (no installs). All work and pushes go to `main`.

## Rules
- **60 days of history, 3 months (90 days) with ⭐ Premium** (`HISTORY_DAYS` / `PREMIUM_DAYS` in `src/worker.js`; the site
  tells the userscript and the page `settings.lookback`, `lookbackFor(me)`). Purchases older than that are refused on upload
  and deleted daily (premium players' older ones are kept 30 days after premium ends, `PREMIUM_GRACE`); a seller not bought
  from in that range drops off the player's list (new sellers take their place) and comes back with the next purchase.
- **Pinned sellers and sellers with a note are never dropped** (`keeps` table: `pin`, `note` flags; only the fact that a note
  exists is sent, the note text stays in the browser). Pinned sellers are shown first in every sort and in the "Open now" strip,
  and pins show on every device. A kept seller with no buys in the 60 days still gets a card ("No buys in the last 60 days…").
- **Removed sellers** (red − in the middle of a card's top row, between the name and the seal, `keeps.hide` = when it was removed): off the player's list on every device, out of their
  top 100, not checked by their userscript (uploads and the daily cleanup leave them out of `usets`; their purchases stay stored
  and the page leaves them out of every total). **A purchase made after the removal brings the seller back** (the upload clears
  `hide`; re-sent older purchases don't), and it can be removed again. Removing unpins. An Undo pop-up follows each removal, and
  ⚙ Settings › Removed sellers lists them with Restore (names remembered in the browser, `gc_removedNames`, in case the site
  forgets them).
- Only **Bazaar buy** log entries are read (log types whose title starts with "Bazaar buy"), and each entry is checked again before it is kept.
- Only sellers **with a bazaar** are ever on the site. A seller found to have no bazaar (or a deleted account) is never shown or
  counted. They are re-checked quietly (on page open, up to 30, only if nobody checked them in the last day; shared), and a
  purchase from their bazaar made after that brings them back (the upload sets `has_bazaar = 1`, with `t`/`u` = now).
- **Steady checks (0.5.14)**: `tornSlot()` lets bazaar checks (`reserve` > 0) go at full speed until only the last `DRIP` (10)
  of the minute's check share (55) are left, then spreads those evenly until the oldest call in the window is a minute old
  (`dripAt`). A long check used to burst ~50 calls and then stand still for most of a minute ("hangs at 46 / 54"); now it
  moves on every ~5 s. They go at once when everything still waiting fits in the free share (`checksLeft()` = the batch's
  checks not yet let through, `checkWait`, plus the job's queue), or when finishing in the next minute's burst needs them used
  now (R > 55 and R <= free + 55, keeping at least 4 spread out). Simulated (finish / longest pause, before → now): 100 checks
  64 s / 56 s → 64 s / 5 s; 105: 64 → 65 s / 9 s; 110: 65 → 109 s / 11 s; 150: 123 → 124 s / 5 s; 160-165: 125 → 150-176 s /
  5 s. So most sizes finish as fast as before; a few just under a full minute's share finish later instead of standing still
  (spreading calls out uses next minute's room: a fundamental trade-off). The hard cap (60 a minute, 30 after "too many") is
  unchanged.
- **Owner dashboard (schema v14)**: only for the site owner, Torn id **4500811** (`OWNER_UID` in `src/worker.js`; a Worker
  variable `OWNER_UID` overrides it, which the tests use). `/api/data` adds `me.owner: true` for the owner only; the page then
  makes a 🛠 button next to ⚙ (there is no button in the HTML for anyone else) and loads `public/admin.js` only when it is
  tapped. Every `/api/admin/*` request checks the owner again and answers "not found" (404) to anyone else; `admin.js` holds
  no data. It shows: overview (players, new this week, active today/this week from `users.last_seen`, written at most hourly
  on `/api/data`; premium now; purchases stored and their size; sellers tracked, checked today, open), the players (search,
  sort, purchases, sellers, premium; +30 days, add or take off days, set an end date, a note, remove premium with two taps;
  the `premium` table since v15), Xanax payments (below), the busiest players today (the daily counters against `DAY_CAP`),
  premium settings (`meta` `premium` = {trialDays, daysPerXanax}, both 14 by default) and the owner's changes (`admin_log`,
  kept a year). A player who hasn't signed in yet can be given premium; it waits for them (their trial goes on top).
- **⭐ Premium (schema v15, userscript 0.5.17)**: 3 months of purchase history instead of 60 days, and **bazaar runs
  (userscript 0.5.18, see below; premium only, not free)**. Settings › Premium lists both and what stays free (the list,
  open/closed checks, filters, item search, pins and notes).
  - **The owner always has premium** (since 2026-12-09): their `premium` row is kept at `until` = 4102444800 (1 Jan 2100,
    `OWNER_UNTIL`) by `ownerForever`: at their sign-in, when their list loads (`/api/data`, if it is lower) and by the hourly
    cron, and `signedIn` gives them `premiumUntil` = that too. So every query on the `premium` table treats them as premium. The
    page gets `premium.forever` and shows "⭐ Premium · always", no premium notices, and "How players get it" instead of
    "send a Xanax"; the dashboard shows their row as "Premium · always (site owner)" without +30 / More…, and leaves them out
    of the Premium / paid counts. Taking it off by hand (database) is undone at the next of those.
  - **Free 2-week trial, once per Torn account**: everyone already on the site got it when v15 went live (migration 15, on top
    of any premium they had); everyone else gets it at their first sign-in (`login`). `premium.trial_at` = when; it is never
    given twice.
  - **"Delete my data" wipes their data but not a running subscription**: the `premium` row keeps only `until` if it is still
    to come (they can come back and use it until it runs out, or add to it with a new Xanax; trial time too) and `trial_at`
    (so the trial isn't given again); the owner's note goes, and the row goes entirely if neither is left. Their `payments`
    lose `sender`/`uid` (a credited one becomes `deleted`: the log id stays so the same Xanax can't be counted again);
    `admin_log` rows about them lose `target` and `detail`; their id leaves every `status.neg`. The button says premium
    stays; disclosed in "Data storage" and in Settings › Account.
  - **Paying: 1 Xanax sent to the site owner in Torn with the message "Gilded Compass" = 14 days** (`daysPerXanax`, changeable
    in the dashboard; days add on top of the time left). Only a Xanax whose message has "Gilded Compass" in it counts
    (`PAY_MESSAGE`, any capitals, with or without the space): the owner gets Xanax for other things too. The userscript sends
    the entry's text fields as `message` (Torn's field name isn't documented, so every text value in the entry's data goes);
    the site checks it and doesn't keep it. Xanax without the message aren't stored; the last read's count of them
    (`payread.ignored`) shows on the dashboard, so if Torn's log ever stops carrying the message, it shows there. The owner's own userscript reads the owner's "Item receive" log (Torn's log type id looked up by title
    in `torn/logtypes`, 4103) after each of the owner's syncs (`checkPayments`, only when `/api/me` says `owner: true`), from
    `premium_launch` (or the last read, `payfrom` in shared storage) on, up to 1,000 entries a read, and sends them to
    `POST /api/admin/payments` {entries: [{id, ts, sender, anonymous, items: [[id, qty]], message}]} (or {entries: [], error} when the
    read failed). The site counts each log id once (`payments` table), only Xanax (item 206) with the message, only after
    `premium_launch`; other items are ignored. A known sender is credited at once (`credited`, days = qty × daysPerXanax, in `admin_log`);
    an anonymous one is `attention`: the dashboard's "Xanax payments" card shows it with "Give to player id". Undo (two taps)
    takes the days off again. Nobody else's script reads their log for this. Payments only count while the owner has Torn
    open with the userscript (every 15 minutes, or a 🧭 tap); the owner's key needs `log` (the "Create the key for me" key has it).
  - **On the page**: a ⭐ Trial / Premium · N days badge next to your name, ⚙ Settings › Premium (status, what you get, how
    to pay with the owner's name and id from `/api/data` `premium`), and notices: welcome (trial on), 3 days or less left,
    ended (for a week). Each OK hides that one notice (`gc_premDismiss`).
  - **Range changes**: when premium starts the userscript reads the older stretch (60 to 90 days) on its next sync; when it
    ends the page and the seller lists go back to 60 days and the daily cleanup keeps the older purchases 30 more days. If the
    range grows again later (0.5.17: `state.lookback`), the script reads the extra stretch again, since the cleanup may have
    dropped it (the site skips purchases it already has).
  - **Welcome tour (page)**: a card above the list (not a pop-up: nothing under it is blocked), shown once per device after
    signing in (`gc_toured`), 4 steps: what it is, how it works (the userscript, your key, the open/closed seals), using
    the list (Check now, Filters, search, visiting, pin / note / remove, ⚙), and premium (free for the first 2 weeks:
    3 months of history, bazaar runs coming soon and premium only, how to keep it with a Xanax and the message). Skip, Back,
    Next, Got it; ⚙ Settings › Help › "Show the welcome tour" shows it again. The premium welcome notice waits while the
    tour is open, and finishing the tour counts as having seen it. The 🧭 card on Torn shows numbered first steps
    (Create the key, paste, Save and sign in, tap 🧭; in Torn PDA just Save) and that premium is free for the first 2 weeks.
  - **Database cost**: premium players keep about half as much again (90 days instead of 60); the cleanup needs one more
    look-up per player. Unlimited history was not chosen because storage would only ever grow.
- **Removed sellers keep their names (0.5.16)**: the daily cleanup used to delete the status row of a seller on nobody's
  list, which includes every removed seller, so the Removed sellers list showed "Player 1234". Now rows of sellers in anyone's
  `keeps` (pinned, noted, removed) stay, `/api/data` keeps carry the name (`[seller, pin, note, hide, name]`), and for names
  already lost the page asks the userscript (`gc:names` with `data-gc-names` ids, up to 50 → `gc:named`,
  `data-gc-names-result` {names, saved}): one Torn `basic` call each, sent to `POST /api/keep-names {names: [[id, name]]}`
  (only the player's own kept sellers, only where the site has no name). Names in the list open the seller's profile.
- **Item search (free, page only)**: the search box also finds items you bought (suggestions under it: "Items you bought",
  most bought first, names starting with what you typed first, or an item id), and Filters has an Items box doing the same.
  A picked item (`st.items`, remembered in `gc_filters.items`, counted in "Filters (N)", cleared by Clear all) shows only the
  sellers you bought it from, **ranked by how many you bought** (then purchases), and each card shows how many of each
  picked item (up to 3). Several items, and items with item types, combine (any of them; `GCAgg.forTypes(…, types,
  itemIds)`). Picked items show as chips under the search box (always in view on phones) and in Filters. While typing, the
  list also matches sellers by the name of an item you bought from them. No Torn calls, no database. Not part of a bazaar
  run (there is none yet).
- **▶ Bazaar runs (premium; userscript 0.5.18, closed-while-you-look skipping 0.5.19, the full bar from the agreed mockup 0.5.20, the bar can be moved 0.5.21, the move sticks on iPhones 0.5.22; shipped 2026-12-08/09 for the owner to test on Torn, no server change)**: going
  through sellers one after another. Pushed on the owner's say-so ("I'll do all the testing") after the automated test below,
  before any try on the real Torn, so the first real runs are the real test.
  - **On the site** (`app.js`, ▶ Run next to Check now; on phones just ▶ so the search box keeps its room): a box with **▶
    Start run** (gold), or while filters or a search are on **▶ Start run with your filters** (gold) and **▶ Run your whole
    list instead** (plain). Under each, one line says what it runs: the filters in words (or "No filters, everyone on your
    list"), the order, how many sellers ("the first 300 of 353 sellers (a run holds 300)" when over `RUN_MAX`), and how many
    were open at the last check; with "not visited" on and more than 300, that starting again after the run takes the rest
    (visited sellers drop out). (Reworded 2026-12-10: "Run what's shown · 300 sellers" next to "Run your whole list · 300
    sellers", both gold, read as the same thing to the owner.) The how-to (the bar's buttons, drag ⠿) comes after, and
    saved runs ("Save these filters"). A run is
    the cards in the order listed (pinned first, then the sort), up to 300 (`RUN_MAX`). The start button is a plain link
    (target _blank) to the first seller known to be open (else the first not known to be closed); its click hands the run to
    the userscript (`gc:runstart` with `data-gc-runstart`: `title` ("Your whole list", or the first part of the filter text),
    ids, names, what the page knew `known: {id: [open, ms]}`, `info: {id: {r: rank, t: [[icon, count, type]] (top 2 item
    types), n: your note, p: pinned}}` for the bar, `watch` = up to 15 of your regulars not in the run, `until` = premium end). Saved runs keep the filters (`{name, f: {chips, items, baz, visit, sort, q}}`, 12 at most) in this
    device's localStorage (`gc_runs`), nothing on the server; starting one works out what those filters show at that moment
    (`listFor`, without changing the screen). Without premium the box only explains runs and links to Settings › Premium;
    with a userscript older than 0.5.20 it asks to update. Premium is checked on the page only (runs need no server).
  - **On Torn** (userscript, `runOnLoad`/`renderRunBar`/`runLookAhead`/`runWatch`/`runGo`): the run is kept in the shared
    storage (`run`, `cleanRun` v2, in `SHARED`, so PDA's pages and the site see it). **The bar** (built from the mockup the
    owner agreed, `runbar-mockup.png` in the chat): on phones a card at the bottom: "🧭 run name · n of N · minutes", ☰ List,
    ✕, a progress line; the seller (#rank, name, top item icons with counts, ● OPEN / CLOSED / PRIVATE / NO BAZAAR); 📌 Pin and
    ✎ Note (your note shown when there is one); ◀ (back), Skip and a big gold **Next bazaar ▶**. On a computer (≥700 px) all of
    it in one row, with a "← S →" hint: → = Next, ← = back, S = Skip (not while typing, not with Ctrl/⌘/Alt; `runKey`).
    - **Moving the bar** (0.5.21; at the bottom it covered Torn's chat buttons on phones): drag ⠿ (start of the title line) or
      the run name up or down (pointer events, the pointer captured by what was grabbed, moves on `window`, `touch-action:none`
      on both so the page doesn't scroll; finger or mouse), or focus ⠿ and use ↑/↓ (24 px a press). Kept on this device per
      layout (`runpos_phone` under 700 px wide, else `runpos`), in the shared storage like the 🧭 button's place (`SHARED`;
      Torn PDA keeps that reliably), and on the bar itself (`data-pos`, read by every redraw, so a redraw never puts it back,
      even with two copies of the script on a page): `{e: 'b', px}` = that far above the bottom, or `{e: 't', px}` = below the
      top once its middle is in the upper half (`#gc-run.gc-r-attop`, column-reverse, so ☰ List and the heads-up open below
      it). Dragged back within 16 px of the bottom = its usual place (`null`). `placeRunBar` keeps it on screen and sets
      Torn's `body` bottom padding (bar height + gap) so the end of the page can still be scrolled above it (none at the top).
      A tap on ⠿ explains how to move it.
      **0.5.22 fix ("it goes back to where it was", players on phones):** the bar redraws itself (every 3 s from `mount`, on
      every `resize`, which on phones fires when the browser's toolbar shows or hides, on ticks); a redraw mid-drag replaced
      the grabbed element, and on iPhones (WebKit) the rest of the touch then goes to the removed element: the drag stops
      following and the lift (`pointerup`) is never seen, and the place was only saved on the lift. Now: no redraw while
      dragging (`data-drag` = last move; deferred to the drop via `runRedraw`; a drag quiet for 3 s counts as over so the bar
      can't stay frozen), no body-padding change mid-drag, `resize` redraws only when the layout changes (`runResize`), the
      place is saved while it moves (every 250 ms and 300 ms after the last move) and on `pointerup` / `pointercancel` /
      `lostpointercapture`. Tested in Chromium with real touch input (`drag.js` in the session scratchpad, 30 checks: redraw
      mid-drag, lift never seen, two copies of the script, Torn PDA storage and plain storage, next bazaar keeps it); the old
      0.5.21 fails the redraw and lost-lift checks. Not tested on a real iPhone (no WebKit here).
    - **Arriving** at a bazaar of the run moves `pos` there and adds it to `trail`; it is **not** marked visited yet. **Next**
      (tap or →) marks it visited (`seen`), **Skip** marks it skipped (`skip`, not visited), then both go to the next open
      seller (`runGo`). **◀** goes to the previous seller in `trail` (`runBack`). **☰ List** shows every seller of the run (✓
      visited / skipped / open / closed / private / no bazaar, blank if not known; where you are) and each is a link: tap = their bazaar, and the run
      carries on from there.
    - Next goes to the first seller after `pos` (going round to any passed earlier) not visited or skipped in this run and
      not known to be closed or gone: the bar's own check (`chk`: "open" believed for 1 minute, `RUN_OPEN_FOR`, the rest for
      3), or the page's "closed" of the last 10 minutes. While you look at a bazaar it checks the next sellers with your key,
      one Torn call each (`tornOther`, the usual limiter), until one is open, at most 12 in a row (`RUN_LOOK`); open/closed
      answers go to the site like other checks. A private bazaar (error 7) is a stop (only a visit can tell).
    - **Closed during the run = skipped**: every 30 s while the run is in use (a seller of it opened in the last 15 minutes,
      Torn on screen) `runTick` looks again at the seller Next points to once its "open" is over a minute old; and tapping
      Next checks it once more first if that look is over 30 s old (`RUN_TAP_FRESH`), then goes to it, or, if it closed, to
      the next open one found (waits at most 10 s for Torn, then goes with what is known).
    - **"X just opened"**: every 2 minutes (`RUN_WATCH_EVERY`), when Next already points to an open seller, `runWatch` looks at
      up to 3 sellers of the run last seen closed, plus the `watch` regulars, the ones looked at longest ago (by the bar or the
      page; each at most every 4 minutes, `RUN_WATCH_AGE`). The first one open is offered above the bar ("… just opened" /
      "… is open" · **Go there next** / **Add to run** · ✕); nothing more is looked at until you answer, and each seller is
      offered once per run (`offered`). Taking it puts them right after where you are, so Next goes there.
    - **📌 Pin** saves on the site at once (`POST /api/keep` with your sign-in, like the page's pin). **✎ Note** opens a box on
      the bar (Enter saves, Esc cancels); the text stays on this device, the site only learns that the seller has a note (as
      with notes made on the page). Both are kept in the run (`info`, and `edits: {id: {at, n?, p?}}`), and the Gilded
      Compass page applies `edits` when it next reads the run (`readRun`, once per edit: `ls` `runEd` = {run key, last at}),
      so the card shows the pin and the note.
    - In Torn PDA each page has its own copy of the shared storage: the bar reads the run again (`freshRun`) on each 30 s tick,
      before Next/Skip, and when the tab comes back into view, so a second Torn tab doesn't undo the first one's progress.
    - **One tap = one page load: only a tap (or key) navigates, never a timer.** A run ends after 12 hours unused
      (`RUN_IDLE`), when premium ends (`until`), or with ✕ (tap twice: "End?") / End run.
  - **Back on the site**: `gc:runget` (on opening, when the tab comes back, when the box opens) asks the userscript how the
    run stands (`data-gc-run`, answered with `gc:run`, now with `skipped` and `edits`); ▶ Run shows "n/N", the box shows "Run
    in progress … n of N visited · Carry on ▸ / End run", sellers visited in the run count as visited (glow) on this device,
    and pins/notes made on the bar show on the cards.
  - Not done yet / ideas: runs aren't synced between devices; the "just opened" watch only runs while a Torn page with the
    bar is on screen (no background checks, by design); the bar moves up and down only (it is nearly full width).
  - Tested locally (`runs.js`, 43 checks; moving the bar with a real touch drag via CDP on a phone-size page, and ↑/↓ on a
    computer): the box (start, saved runs: save, start with own filters, keep, delete,
    non-premium), the bar on a computer and a phone (every part above is on it), Next = one page load and marks visited,
    a seller that closes while you look is skipped, Skip, ◀, ☰ List and jumping from it, → key, 📌 Pin saved on the site, ✎
    Note shown on the bar and on the site's card, "just opened" offer and Go there next (a run made in the test with one
    seller due a look), visited/pins/notes back on the site, ✕ twice ends it, nothing blocked by the CSP. Not tested on the
    real Torn yet (the owner tests).
- **Content-Security-Policy (on since 2026-12-08; report-only 2026-12-02 to 12-08, no reports in that time)**: `public/_headers`
  sends `Content-Security-Policy`:
  scripts only from this site (`'self'`, so no inline `<script>`, no `onclick=`, no `eval`), styles from this site, inline
  styles and Google Fonts, fonts from fonts.gstatic.com, connections only to this site, no plugins, no `<base>`, no form
  posts, no framing. Anything else is blocked, and the browser reports it to its console and to `POST /api/csp-report`, which the Worker writes to its log (Cloudflare dashboard: the Worker > Observability > search
  `csp`; addresses without `?query`/`#part`, a repeat once per 10 minutes, nothing stored). Reports from players' phones
  (Torn PDA has no console) show up there too: a `script-src-elem` report with `"blocked":"inline"` and a sample starting
  `// ==UserScript==` would mean a userscript manager injects scripts in a way the policy blocks. **Anything new from
  outside (another font host, a script from elsewhere, images) must be added to the policy first, or it is blocked.** To go
  back to watching only: rename the header to `Content-Security-Policy-Report-Only`. Tested enforced (tests `csp.js`,
  `owner.js`, `premium.js`: the page, Check now, the userscript link-up, the filters, the owner dashboard, premium and the
  welcome tour work, nothing blocked, with the userscript injected the way managers do it); the other browser tests inject the
  userscript as inline `<script>` tags, which the policy blocks, so they need `bypassCSP: true` in the browser context.
- **Security and bug review fixes (0.5.15, schema v13)**, from an outside review of 0.5.14:
  - **The key is never saved on the Gilded Compass page.** In Torn PDA (or without GM storage) the page's own storage is the
    site's `localStorage`: `sset('apikey')` there writes `""` instead (`noLocalKey()`), `loadShared` removes an earlier copy, and
    `matchKeyCopy` does nothing there. The key lives in `PDA_storage` (or Tampermonkey's storage) and on Torn pages. Note: in
    Torn PDA, userscripts run inside the page, so code on the page could still reach PDA's shared storage while the script runs.
  - **Wording**: the key goes to the site *when you sign in* (sessions last 180 days, or until Sign out / Delete my data), in
    the userscript header, its setup card and the site's "Key storage & sharing" row.
  - **Duplicate uploads (#6)**: `POST /api/purchases` reads the player's bundles that can hold the same purchases
    (`tmax >= oldest in the upload`) and stores only log ids not stored yet (also once each within the upload); nothing new =
    nothing written (`last_upload` unchanged, so open pages fetch nothing). Answer: `{inserted, already}`. Older duplicates age
    out with the 60 days. The userscript's sync lock (`lock`) is shared through `PDA_storage` too, and a tap / Check now waits
    (up to 30 s) for a sync another page is doing instead of reading the same stretch at the same time.
  - **Negative answers are confirmed per player (#3)**: `status.neg` = JSON list of the players whose own key said "no
    bazaar" / "account gone" / "private" (`"*"` = everyone: the ones stored before v13). A positive answer clears it; a new
    negative starts it with the reporter; the same negative from another player adds them (`saveStatements(…, uid)`). For anyone
    not on the list, `/api/status` shows that seller as not checked yet (`[id, null, null, 0, 0, name, name_t]`, SQL
    `UNCONFIRMED` / JS `unconfirmed()`) and `/api/fresh` leaves it out, so their own key checks it once. One player (or a modified
    script that uploads a fake purchase to get a seller on its list) can no longer hide a seller from everybody else.
  - **Tampermonkey network errors** (`onerror` / `ontimeout` / `onabort` get a response object, not an Error) become Errors
    with `noReply`, so they are retried and read "Network error: …" instead of "[object Object]".
  - **Item list**: `itemsat` is set to "try again in 6 hours" first and to now only after `POST /api/items` answers 200 (a key
    without `torn items`: a week).
  - **Hardening**: `@connect` is only `api.torn.com` and `gilded-compass.mysterydryad.workers.dev`; the `site` storage
    override only accepts `http://127.0.0.1` / `localhost` (tests); the page shows the player id as a number; Torn v2 calls
    send the key as `Authorization: ApiKey …` (if Torn answers code 1/2 to that, the call is repeated with `?key=` and, if that
    works, the page keeps using the address: `keyInAddress` in the debug sample; v1 calls always use `?key=`); the 🧭 link no
    longer carries `#t=` and the page ignores a `#t=` whenever the userscript can hand over its own sign-in (0.5.0+), so a link
    made by someone else can't sign the page into their account; the debug sample and its card say they include a few raw
    purchase log entries and sellers' bazaar replies. The Content-Security-Policy followed on 2026-12-02 (above).
- **Visited = recently (page only)**: the Visited / Not visited filters use `glowing(id)`: a visit within the glow time chosen in
  ⚙ (`gc_span`: 30 min, 1 hour, 4 hours, 1 day) and after Reset glow (`gc_resetAt`). They used to count any visit ever made on
  this device, which a phone can't show (the card's "✓ visited" line is hidden on phones), so "Not visited" looked wrong. The
  20-s glow tick (`refreshGlow`) re-renders when the filter is on and someone moved between the two (a new visit, or a visit
  past the glow time); a changed glow time or Reset glow applies at once. Sort by "last visited" still uses every visit.
- **Remembered filters (page only)**: the item types, Open/Closed and Visited picked last come back when the page opens again
  (`localStorage` `gc_filters` = {chips, baz, visit}, saved on every change and on Clear all; unknown values are ignored; the
  sort box was already remembered in `gc_sort`; the search box starts empty). A remembered type with nothing in it now still
  gets its chip (count 0) so it can be seen and turned off.
- **Faster checks (0.5.13)**: one Torn call per seller gets bazaar AND name: v1 `user/{id}?selections=basic,bazaar` (Torn
  counts one call however many selections; v2 `user/{id}/bazaar` answers error 7 for other players, so v1 is asked first and
  v2 only when v1's answer can't be read or says "wrong key"). The names come with the results in one `POST /api/bazaar`;
  only names a check didn't bring (private bazaars) are looked up on their own. Six calls stay on the go at once (a pool, not
  rounds that wait for the slowest), the limiter allows 60 a minute (5 kept back for log reads and key checks), the page asks
  for every card it shows at full speed (only the quiet re-check of hidden sellers goes slowly), each batch asks the site for
  the lock and for recent checks at the same time, Check now starts the bazaar checks while the log is read (new sellers join
  the front), the shared storage is read all at once, and log pages are 0.4 s apart (was 1.2 s). Each plain open/closed
  answer goes to the page the moment Torn gives it (`gc:checkpart` with `partial: true`, gathered for 0.3 s; the page shows
  it without refreshing from the site). The page's key check (`gc:keycheck`) is answered at once from `keychk` when this key
  passed in the last 6 hours (re-asked quietly when over 30 minutes old), so the list no longer waits for Torn to open.
- **Private bazaars (0.5.12)**: Torn's error 7 means "A requested selection is private": that player's bazaar can't be read by
  any key. The result is stored as `missing = 2` (0 = fine, 1 = no such player); the card shows a dotted "Private" seal, stays on
  the list (you bought from their bazaar), and counts as neither open nor closed (filters and "Open now" leave it out).
  A batch of 8+ where most answers are "private" is not believed (Torn or the key refusing, not everyone going private): those
  answers are dropped, like the "mostly no bazaar" guard. Each batch's seals go to the page as soon as the site has them
  (`checkBazaars(ids, fast, posted)`), before the batch's name lookups.
- **Torn's older call for other players (0.5.11)**: v1 `user/{id}?selections=...` for other players' bazaars (as other Torn
  tools do), since v2 answers error 7 for them. (0.5.11 and 0.5.12 asked v2 first and remembered v1 for a day in `bazv1`;
  0.5.13 asks v1 first, see above.) A batch of 4+ with no usable answer at all stops the check with a
  message instead of going round at "0 of N". The page no longer adds to the total itself (the userscript reports it, also
  right after a Check now during a check).
- **Reading Torn's answer (0.5.10)**: `bazaar_exists` decides "no bazaar" (if Torn ever leaves it out: assume they have one);
  only error 6 ("Incorrect ID") means "no such player" (error 7 leaves the seller as it was), and it clears if a later check
  finds the player. A batch of 8+ where more than half come back "no bazaar"/"no such player" is not believable: those answers
  are dropped (`suspectBatch` in the debug sample). The site only takes "none" answers from userscripts that send `p: 2`.
  The debug sample keeps Torn's raw reply for the last few "none" answers (`noBazaarReplies`). Schema v12 reset every earlier
  "no bazaar"/"no such player" verdict to "not checked yet" (one user's whole list had been hidden).
- No site password. The userscript signs in with the player's own Torn key. The key is used for one Torn call (`user/basic`: who owns this key?) and is never stored. It gets a random token, and only its SHA-256 is kept (sessions last 180 days). The page gets that token from the userscript (`gc:token` / `gc:signin`); `#t=` in the address is only used with userscripts before 0.5.0 (0.5.15 no longer adds it); the page has no key box.
- Each player's purchases are stored under their player id and only returned to them. Bazaar flags and seller names are shared (public Torn info), and a player can only report results for sellers in their own list.
- **No secrets** at all on the Worker (the old `TORN_API_KEY` can be deleted). The site owner's Cloudflare login is the only password.

## Pieces
| File | What it is |
|---|---|
| `gilded-compass.user.js` | Userscript (Torn PDA + Tampermonkey). Settings: the Torn key only (Custom: user basic, log, bazaar; torn logtypes, items). Signs in to the site, reads the bazaar-buy log (incremental, resumable) and POSTs purchases, and checks the player's sellers' bazaars (see "Bazaar checks"). 🧭 tap opens `SITE/#t=<token>` (signed in); hold for settings; drag to move it (phone and computer positions saved separately as `gc_btnpos_phone` / `gc_btnpos`, "Reset 🧭 position" in settings). Site: https://gilded-compass.mysterydryad.workers.dev |
| `src/worker.js` | Worker for `/api/*` only (the page is served straight from `public/`). |
| `src/logic.mjs` | Pure Worker logic (change detection, validation, tokens). Tested in `test.js`. |
| `public/aggregate.js` | Totals per seller and item type, run **in the browser**; `forTypes` gives the totals for several picked item types at once (a purchase counts once if any of its items is picked) (free Workers get ~10 ms CPU per request). Tested in `test.js`: 23k purchases in ~25 ms. |
| `public/index.html` | The page (no build). Without the userscript (or before it is set up, or signed out) a gate screen with Torn's API-key disclosure table, then the **Compass cards** design: an "Open now · your regulars" strip (15 regulars: pinned first, then most bought from; shown as open only if the userscript saw them open in the last 5 minutes), a sticky search / sort / Check now bar, a one-line summary, item-type chips with icons, and one card per seller (rank, gold seal: filled = open, hollow = closed, dashed = not checked yet; top item types as icons; buys, items, spent; visit glow; note). Seller names and the strip open the seller's bazaar, `https://www.torn.com/bazaar.php?userId=<id>#/` (the id must come before the `#`, or Torn shows your own bazaar; `#/` on the end, as TornTools and Torn PDA do); the small [id] opens their profile (and is not counted as a visit: only links to the bazaar are). |
| `public/theme.js` | The colour mode (light / dark / device), loaded in the head so it applies before the page draws. |
| `public/app.js` | Everything the page does in the browser (was inline in `index.html`; files only, so the Content-Security-Policy can allow `'self'` scripts only). Loaded right after `aggregate.js`. |
| `public/_headers` | Security headers for the page, including the Content-Security-Policy (on, see above). |
| `wrangler.toml` | Assets, D1 binding, hourly housekeeping cron. |
| `schema.sql` | Copy of the tables (the Worker creates them itself). |

## API
`POST /api/login {key}`, `POST /api/logout`, `GET /api/me`, `GET /api/data` (my raw purchases `[ts, seller, items, cost_each, cost_total]` plus Torn's item list, built as JSON by D1 in chunks of 20k rows; the page adds them up),
`GET /api/status?since=` (my sellers' flags and names changed since), `POST /api/purchases {buys}` (idempotent by log id), `POST /api/tops`, `GET /api/settings` (`{lookback: 60}`, fixed; POST changes nothing), `POST /api/forget` (delete all my data),
and for the userscript's checks: `GET /api/sellers` (my seller ids and my top 100), `POST /api/bazaar {results: [[id, is_open, has_bazaar, missing]], names: [[id, name, missing]]}`
(at most 100 of each; only my own sellers; only changes are written; replies `{checked, changed, needName}`), `POST /api/items {items}` (Torn's item list, kept for me),
`POST /api/keep {items: [[seller, pin, note, hide]]}` (0/1, null or missing = unchanged; hide = removed; at most 200 per call and 3,000 marked sellers; only changes
are written; a seller not on my list yet is added back to it, e.g. a note kept on a device for a seller dropped before pins existed;
replies with the full `keeps` list, which `/api/data` also returns).
Gone: `/api/check-now`, `/api/probe` (they used the site's own key).

## Keeping the free Worker light
Big replies (`/api/data`, `/api/status`) are built as JSON text inside D1 (`json_group_array`) and only glued together in the Worker.
The top-100 ranking after an upload is one SQL statement. Tested with a history the size of the reference (23,094 purchases, ~4,900 sellers):
`/api/data` is about 880 KB (compressed by Cloudflare), uploads of 1,000 take under 50 ms, and the page loads in under a second.

## Keys
Reading logs needs a **Custom key with log ticked** (or Full). Public and Limited keys are refused by Torn for logs (Arbitrage found Limited gets code 16).
Signing in to the site works with any key, Public included (only `user/basic` is used).

## Bazaar checks (the player's own key, in the userscript)
Since userscript 0.5.0 / schema v5 the site never calls Torn for bazaars. Each player's userscript checks **their own sellers** with
**their own key**, only from the list page and never on a timer (0.5.7):
- **When the list opens**: the 15 regulars and the cards shown (the first 100). **Cards shown later** (Show more, a filter, a search) are checked
  once, shortly after they appear (`CHECKED` remembers what this visit already asked for).
- **Check now**: reads the log (`gc:sync`), then new sellers, the regulars and all the cards shown.
- **The first check counts for every player** (schema v10, `status.ck` = when any player last checked the seller, written at most
  every 2.5 minutes per seller, `CK_EVERY`; capped at 100,000 per player per day). Before each batch the userscript asks
  `POST /api/fresh {ids}` (→ `{now, rows: [[id, open, has bazaar, gone, ck]]}`, own sellers only) and skips the ones checked
  within 5 minutes (opening, Show more) or 30 seconds (Check now; Torn's own cache is about 30 s), using that answer instead
  (the page shows "N already checked recently").
- Requests: `gc:checkall` with `data-gc-checkall` = {ids, fast, within, later}: the first `fast` go 6 at once as fast as the
  limiter allows (the page sends `fast` = all of them), the rest 10 per batch at one call every 1.5 s; a request goes to the
  front (or the end with `later`) of a check in progress, and a slow batch in progress stops early for it. Each queued seller
  is fast or slow (`job.slow`) and keeps that through a rate-limit wait or a retry; fast ones always go first. A seller a batch
  didn't get to goes back in line (never dropped); one whose answer couldn't be read is tried once more.
- Each batch goes to the site (`POST /api/bazaar`) and to the page (`gc:checkpart`: {results (each [id, open, has bazaar, gone,
  ck?]), done, total, changed, shared, finished, error}); the page applies results at once, refreshes from the site, and shows
  "Checking bazaars… 40 of 115", then "Checked 115 bazaars (40 already checked recently, 12 changed)".
- **Torn's limit (0.5.8)**: Torn allows 100 calls a minute for everything using the key (Torn PDA, other scripts, this one), so
  every Torn call this script makes goes through `tornSlot()`: at most 60 in any rolling minute (0.5.13; was 50), 30 for 10 minutes after Torn
  says "too many". If Torn still says slow down (code 5 / HTTP 429) the check waits a minute (page: "Torn's limit for your key
  was reached… waiting a minute, then carrying on", `waiting` in `gc:checkpart`), tells the page as soon as it carries on, and
  goes on (5 times at most). A key that can't look at bazaars (code 16): stop. Other errors: retry the batch twice, 5 s apart.
- **Several devices (0.5.9)**: one list page checks at a time for each player. Before each batch the userscript takes a claim on
  the site (`POST /api/lock {dev}`: a random id per open list page, `meta` row `lock:<uid>` = {dev, until}, 150 s, renewed with
  every batch, taken in one statement so two devices can't both get it; `{release: true}` when done; expired claims are deleted by
  the daily cleanup). A page that finds the claim held calls Torn for nothing: every 10 s it takes the other device's results
  from `/api/fresh` (the page says "your other device… is checking: using its results"), and checks what is left once the
  claim is free. If the holder closes, the claim runs out after 150 s.
- **One "last synced" point (schema v11, `users.synced_to`)**: after a sync has read and sent everything, the userscript reports
  `POST /api/synced {upto}` (the newest log entry); `/api/me` returns `syncedTo`, and a device whose own point is older starts
  reading the log from there (not after a "Delete my data", and not in the middle of its own half-done read).
- Torn PDA's `PDA_httpGet/Post` have no time limit, so a request it drops used to hang the check forever: `http()` now gives up
  after 45 s and `httpRetry` tries again. Slow batches are 10 sellers (progress every ~15 s); progress counts each seller once.
- The page shows an error or the waiting note only while it is current (it used to keep the first "busy" note to the end).
- **Regulars** (15: pinned first, then most bought from): "Open now" shows the ones whose newest answer is "open" from a check
  this visit asked for (its own or another player's), or newer news from the site; the header says "checked N ago" (the oldest).
- Torn replies: code 6/7 → account gone (`missing`), code 5 / HTTP 429 → stop and post what was done, code 16 → the key lacks `bazaar`
  (`KEY_NO_BAZAAR` shown on the page via `data-gc-keyerr`; background rounds pause 30 min).
- **The key must have everything (0.5.4).** Needed: user basic, log, bazaar; torn logtypes, items (exactly what "Create the key
  for me" ticks). `checkKey` asks Torn's `key/info` (Custom keys list their selections; Full keys have everything; Public, Minimal
  and Limited keys can't read the log). If `key/info` doesn't answer it tries user/log, user/basic, user/1/bazaar and
  torn/logtypes, and never blocks on a Torn hiccup (network error or rate limit = unknown). The result is kept per key as
  `keychk` = {tag (short hash of the key), at, missing} in shared storage.
  - **Save** checks first: anything missing → the key is not saved, the list does not open, and the box says exactly what is
    missing ("missing bazaar under User and items under Torn"). (It used to test the player's *own* bazaar, which Torn refused for
    some correct keys.)
  - **Tap 🧭** opens the list only for a key that passed; a key never checked (e.g. after updating) is checked on that tap and the
    box offers "Open my list" once it passes. Torn pages check an unchecked key in the background after 3 s.
  - **The list page** asks the userscript (`gc:keycheck` → `data-gc-keycheck-result` {missing, text}) before showing the list,
    and shows a "Your Torn key needs a few more permissions" screen if anything is missing.
  - A bazaar check refused with code 16 marks `user bazaar` missing (notice on the page, background checks stop).
- The Worker keeps a result only for sellers in that player's `usets`, writes a row only when the answer changed (`statusChanged`), takes a
  name the first time (renames after 7 days), and counts changes against the player's daily cap (5,000).
- Weekly the userscript sends Torn's item list (`torn/items`, needs `items` ticked) to `POST /api/items`; the page uses the player's own list, else the old shared one.
- Trust: a player could report a false open/closed for their own sellers; the next honest check by anyone corrects it.
- Cron (hourly, `17 * * * *`): schema upgrades and dropping sign-ins older than 180 days. No Torn calls.

## Database limits (Workers Paid since 2026-11-13)
Workers Paid includes 25 billion rows read and 50 million rows written a month (then $0.001 per million reads, $1 per million writes),
30 s CPU per request, and no daily reset. Every index adds one written row per write.
History: on the free plan (100,000 writes / 5,000,000 reads a day) the old minute cron used ~155,000 writes a day, and a newcomer with
26,174 purchases needed ~100,000 writes for their first sync; both caused HTTP 500s until midnight UTC. Schema v4/v5 keep writes low anyway:
- **Purchases in bundles** (`pbatches`: one row per upload of up to 1,000-2,000). Measured: that newcomer's first sync is
  ~12,100 rows written (almost all of it the ~2 rows per brand-new seller in `status`), was ~100,000. A re-sent purchase is
  stored again but counted once by the page (same log id).
- **Seller list per player as one row** (`usets`, merged in SQL on each upload). Privacy filter for polls and bazaar results.
- **Top 100 worked out by the page** (`POST /api/tops`, only the differences are written; `tops` table). No server ranking.
- **Bazaar checks** (by the userscripts): a seller's row written only when its answer changed, a name found with the first
  check goes in the same row write. v5 dropped the old cron's indexes (`status_kind`, `tops_seller`), one written row less per change.
- **60 days (90 with premium)** (schema v6; v15): each bundle stores its newest purchase time (`pbatches.tmax`). Once a day (the hourly cron,
  first run of each UTC day, marker `meta.pruned`) the Worker deletes bundles whose newest purchase is older than 60 days, rebuilds each
  player's `usets` from the purchases inside the 60 days plus their pinned/noted `keeps`, minus removed ones (`LIST_CTE`; players with
  nothing left are removed), and deletes `tops` and
  shared `status` rows of sellers no longer in anyone's list. A bundle that straddles the line stays until its newest purchase is old (the page and seller lists
  only count purchases inside the 60 days). Logged as `prune: bundles N players N tops N sellers N`.
- **Per player per day** (UTC), as a cost guard: 2,000 uploads, 300,000 purchases, 40,000 new sellers, 200 top-100 updates,
  20,000 bazaar changes, 5 item lists. Worst case about 150,000 written rows for one player in a day. Over a cap: HTTP 429 with a
  message; the userscript keeps the rest and sends it later.
- Reads measured (player with 4,000 sellers / 26,174 purchases): status poll 4 rows (changed rows via `status_u`, then the
  player's own kept in the Worker; doing it the other way read 12,000), first poll ~8,000, full data ~60 (bundles), only-new data
  a few rows; `/api/me` 1 row.
- Errors come back as `{error}` text (a database-limit error says so) and are logged (`[observability]` in wrangler.toml).
- The page polls `/api/status` every 5 s while in use (once a minute after 10 idle minutes).

## Tested locally
`wrangler dev --local --test-scheduled` with a mock Torn (`TORN_BASE` var) and two players: sign in (good, wrong and badly shaped keys), uploads, data kept apart, no-bazaar sellers hidden, delete my data, sign out.
Playwright (0.5.0): gate without the userscript (and the userscript arriving late), setup with the new key link and bazaar test, opening from 🧭,
the quick check on open (seals and names filled from the player's key), Check now (new seller first; a second press changes nothing),
a fresh tab signed in through the userscript, sign out and back in, a key without `bazaar` (notice), results for someone else's sellers ignored, `/api/check-now` gone.
Upgrade v4 → v5 tested on a database made by the old code (indexes dropped, sign-ins kept); v5 → v6 (60 days) and v6 → v7 (keeps) too.
Pins (Playwright): a pin moves the card to the top and shows on another device; after every purchase is aged past 60 days and the
cleanup runs, only the pinned and the noted seller stay (with their status rows); a note kept on the device for a seller that had
already dropped off brings it back; an unpinned seller stays on screen until the next reload, then is gone.
Premium (v14 → v15 on a database made by the live v14 Worker, and Playwright): launch trial for players already there, trial
once for a new player (also after Delete my data), 90 days vs 60 on upload and in `/api/me`, the cleanup keeping a lapsed premium
player's older purchases 30 days, payments counted once (Xanax only, after launch, anonymous needs the owner), undo and give,
another player can't send payments, a saved old default of 30 days per Xanax becoming 14; in the browser: the owner's script
reading the Item receive log and crediting the sender, badge, notices (welcome, 2 days left, ended), Settings › Premium, the
dashboard's payments card with the security policy on, the list going back to 60 days, and the older stretch read again when
premium comes back.

## The page and the userscript
- The userscript also runs on the Gilded Compass page (second `@match`), with no button there. It marks the page with
  `data-gc-userscript="<version>"`, `data-gc-checkedat` (ms) and `data-gc-keyerr`, and answers events (result in an attribute, then an answer event):
  `gc:token` (sync: `data-gc-token`), `gc:signin` → `gc:signedin` (`data-gc-signin-result` {token} or {error}), `gc:sync` → `gc:synced`
  (`data-gc-sync-result` {added, sellers} / {error} / {busy}), `gc:check` with `data-gc-check-ids` → `gc:checked` (`data-gc-check-result`
  {checked, named, changed, error} / {busy}), `gc:debug`, `gc:resetpos`.
- The page waits up to 4 s for `data-gc-userscript` (a MutationObserver keeps watching after that), takes the userscript's token, and on a
  401 asks it once to sign in again. Userscripts older than 0.5.0 get an "update" notice (they can still sync purchases, not check).
- Torn PDA keeps each site's storage separate, so `apikey`, `token`, `me`, `sync`, `ckpos`, `ckat`, `itemsat`, `keychk` and `lock`
  are also kept in `PDA_storage` (shared by every page, as in Arbitrage). On the Gilded Compass page the key is kept only there.
- **Wrong-key recovery (0.5.2):** in Torn PDA every open tab keeps its own copy of the key and of the saved state, so one tab with an
  out-of-date key (e.g. after the player made a new key) used to save "needs setup" and leave the 🧭 box stuck on "Torn rejected the
  API key". Now a Torn code 2 first tries the shared copy, this page's copy, PDA's key and the same key again (`recoverKey`) and keeps
  the one that works; a tap with an old error re-tests the key (`recheckKey`); any successful sync clears "needs setup". The debug
  sample shows `keyLooksRight`, `keyCopiesMatch`, `keyFixedAt` (never the key).
- Self-repair instead of a Re-send button: at the start of a sync, if the site holds 0 purchases (`GET /api/me` → `purchases`) but this
  device has synced before, the whole log is read again. (So "Delete my data" alone comes back on the next sync; the page says to remove the userscript too.)

## Settings (⚙ on the site, signed in only)
A page inside the main page (`#settings`, browser Back works): Purchase history (explains the fixed 60 days; no choices),
Visits (glow time, Reset glow, Clear visit marks), Appearance, 🧭 Userscript (version, what it checks and when, last check, key problems; Reset 🧭 position),
Help (Copy debug sample: page facts plus the userscript's sample via `gc:debug`, never a key), Account (Sign out, Delete my data),
and the data/key disclosure.
- `lookback` is 60 for everyone (in `/api/settings`, `/api/data` and `/api/me`; the old per-player `set:<uid>` rows were removed in v6).
  The page only counts purchases inside it. The userscript (0.5.1) never reads further back than 60 days, even if the site doesn't
  answer; if an earlier, shorter range left part of the 60 days unread, it reads just that stretch (`state.oldest`, resume kind `older`).
- The userscript's own box is now only the key and sign-in; everything else lives here.

## Repo hygiene
- The repo was recreated on 2026-11-12 so no old commit carries a personal email address. Commits use no-reply addresses only
  (GitHub setting "Keep my email addresses private" is on). Never commit keys, tokens, passwords or email addresses.
- Cloudflare Workers Builds is connected to this repo (branch `main`); every push deploys. Only `main` is pushed.

## Deploy (no PowerShell): Cloudflare dashboard + GitHub
1. D1: Storage & Databases > D1 > Create `gilded-compass`; put its id in `wrangler.toml` (`database_id`).
2. Workers & Pages > Create > Import a repository > this repo, branch `main` (Workers Builds deploys on every push).
3. No Worker secrets are needed (the old `TORN_API_KEY` can be deleted under Worker > Settings > Variables and Secrets).
4. Userscript updates: GitHub webhook -> Greasy Fork (https://greasyfork.org/en/scripts/605140-gilded-compass) -> Tampermonkey / PDA.
   Users only get an update when `@version` goes up, so bump it (and `VERSION`) with every userscript change.
