# Gilded Compass 🧭

Ranks every Torn bazaar seller you have bought from, filterable by item type (plushies, flowers, $1 items…),
with a live Open/Closed flag, a Check now button, visit highlights and private notes per seller.
Only sellers with a bazaar are ever shown. The list covers your last 60 days of bazaar purchases (3 months with ⭐ Premium, which also brings bazaar runs: ▶ Run on the site, then a bar on Torn takes you from one open bazaar to the next, with Skip, back, the whole run as a list, 📌 Pin and ✎ Note, and a heads-up when a seller who was closed opens. Premium has a free 2-week trial for everyone, then each Xanax sent to the site owner in Torn with the message "Gilded Compass" adds 2 weeks); pinned sellers and sellers with a note always stay, and any seller can be removed with the red −.

- **Userscript** (Torn PDA / Tampermonkey): reads only your *Bazaar buy* log and sends it to the site, and checks whether those sellers' bazaars are open, all with your own Torn key (Custom: user basic, log, bazaar; torn logtypes, items). The 🧭 button on Torn opens the site, signed in as you.
- **Website**: free Cloudflare Worker. It only works with the userscript on the same device; your key is never stored there, and you only ever see your own purchases.

**Install:** https://greasyfork.org/en/scripts/605140-gilded-compass (Tampermonkey or Torn PDA). Updates arrive automatically.

Read-only: nothing here ever acts in the game. Developer notes: [HANDOFF.md](HANDOFF.md).
