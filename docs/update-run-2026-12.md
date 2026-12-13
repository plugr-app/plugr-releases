# Update run — December 2026

Running log from Claude driving Plugr 1.0.36 on the Mac mini: doing the real
updates through each developer's companion app, and noting anything that is
wrong, confusing or could be better. Newest notes at the bottom of each section.

## Baseline (1.0.36, scanned 2026-12-13)

4,509 items · 1,823 updates available · 1,381 up to date · 1,010 check manually ·
213 no source · 40 check failed · 4 ignored · 72% auto-checked.
Companion Apps tab: 25 companions, 3,054 items managed, 1,466 updates.

## Bugs

- **A1AUDIO: every format of both products reads "Check failed".** In October
  the render path got A1TriggerGate to `current 1.44`. Investigate.
- **"Check failed" is 40, up from 11 in October.** Something regressed or
  several sites changed. Investigate as a group.

## Improvements (UX)

- **App menu says "plugr" in lowercase** — About plugr / Hide plugr / Quit plugr.
  Brand is "Plugr". (Electron takes the menu name from `app.name`.)
- **Companion Apps counts ITEMS, not updates.** MPluginManager shows
  "538 updates" and Softube Central "414 updates" — each is ONE installer run
  that covers every plugin and format. The real job is a handful of clicks,
  but the numbers make it look like a thousand. Suggest showing products
  (and, for single-train vendors, "1 update covers 538 items").
- **"Newer than registry" is internal jargon** — users don't know what "the
  registry" is. Suggest "Newer than published" or "Ahead of latest release".

## Update log (by companion app)


## AI connector — what I wished I could ask Plugr directly

Josh's idea (2026-12-13): a Claude/MCP connector built into Plugr. This run is
its spec — every time I have to screenshot or export to learn something, it
goes here.

- **Read the library and update results.** Plugr's cache lives in a
  macOS-protected folder, so the only ways in were screenshots or a CSV
  export. `list_plugins(filter)` / `get_plugin(id)` with status, installed
  and latest version, source URL, companion app, used-in-projects count.
- **Why a status is what it is.** "Check failed" in the list view gives no
  reason; you have to open each plugin. `explain_status(id)`.

## Run log — 2026-12-13 (Claude driving the mini)

### Bugs found
- **iZotope companion is wrong.** Plugr routes 217 iZotope items to *iZotope Product Portal*. On this Mac the Portal is v1.4.9, **x86_64-only, and Rosetta is not installed**, so it cannot launch at all. iZotope products are now updated through **Native Access** (verified: Ozone 12.2, Nectar 4.2, Insight 2.7, Relay 1.8 all listed there). Registry fix: iZotope `companionApp` → Native Access. General lesson: a companion app Plugr points at should be checked for "can it run here" (Plugr already knows Intel-only + Rosetta state from §6i).
- **Stale scan looks like 538 pending updates.** Melda: every bundle on disk was already 18.00 (installed 11:36, scan was 11:27). Plugr has no way to notice the companion app updated things after the last scan. Candidates: (a) pluginWatcher should already catch in-place bundle replacement — check why it didn't; (b) "Rescan" button on each Companion card that does a targeted rescan of that companion's items.
- **Vendor reused a bundle identifier for a different product → a stale user source misfires.** Antares `com.Antares.AutoTuneCore` now belongs to *AutoTune* (2026, v1.2.1), but a June user addition on that identifier points at the Pro 11 notes → reads `1.2.1 → 11.6.0`. User additions keyed by identifier never re-validate. Guard idea: store the installed version at save time; if installed MAJOR later drops, or the item name changes, treat the addition as suspect (warn / ignore). Also its regex starts `toTune\s+Pro` — the pre-fix word-cut bug.
- **Plugr's "latest" disagrees with Native Access:** Massive X Plugr 2.0.1 vs NA 1.7.2; Nectar 4 Plugr 5.0.0 vs NA 4.2.0 (5.0 is the paid Nectar 5 — the chip handles that, but the source is about a different product per §6f-quater); Kontakt 8 Plugr 8.12 vs NA 8.15.2.

### UX notes
- Companion card "OPEN" is the right action, but there's no "what will I get" — showing the version the companion will install (installed → latest) on the card would make it a to-do list.
- Rescan selected lives only in the right-click menu; there's no way to rescan "everything managed by Softube Central" after running it. Add a Rescan button per companion card.
- **macOS installs packages serially** (installd queue). Running Softube + NA + PA + Arturia "in parallel" just queues their pkgs; Softube's 100-pkg batch blocked everyone else. A connector/orchestrator should run companions **one at a time**, biggest-impact-first, and tell the user the queue is serial.
- **Disk pressure during updates.** Replaced bundles stay in Time Machine local snapshots and companions stage downloads in /var/folders, so a big update run temporarily needs tens of GB. Mini started at 37 GB free and bottomed at ~12 GB. A pre-flight "you have N GB free, this run needs ~M" check would be valuable.
- **Disk-space feature idea — "Format cleanup".** On this Mac: 911 VST2 bundles = 30.5 GB. 816 of them (25.3 GB) have a VST3 twin from the same developer AND appear in none of the 388 scanned projects as VST2. 53 (2.5 GB) are used as VST2 in projects — keep. 50 (3.2 GB) have no VST3 twin — keep. Plugr is uniquely able to compute this safely because it knows both formats and project usage.
- **Pending Ableton update detected on disk:** `/Applications/.Ableton Live 12 Suite_updated.app` (12.4.7) sits next to the live 12.4.6 app until Live restarts. Plugr reports Live as 12.4.6/outdated while the update is already downloaded — could detect `.<App>_updated.app` and say "update downloaded, restart Live to apply".
- **Companions that need a sign-in** (FLUX:: Center) or that self-update first (Softube Central, Arturia SC, XLN, reFX Cloud, NA 3.27.1 pending) — every one of them updated itself before it would update plugins. The connector flow should expect a self-update + password step per companion.
- **Plugr vs companion disagreements:** XLN says Life DAW Recorder is up to date; Plugr says 1.2.0 → 1.3.4. RC-20 is installed as a TRIAL (explains its check-failed weirdness — maybe trial installs should be marked).
- **Slate / Complete Access Hub had 31 updates Plugr never flagged** (Virtual Mix Rack + modules). Plugr only tracks the Hub app itself as an item with a source. Slate's plugin items need a source or at least the companion mapping so they count on the CAH card.
- **FLUX SpatRevolution** shows outdated in Plugr but the signed-in FLUX account doesn't own it (only free BitterSweet/StereoTool). Plugr can't know licensing; worth a "not in your account?" hint when the companion doesn't list a product.
- **reFX Cloud signs you out when it self-updates.**
- **Rosetta got installed mid-run** (Josh answered the macOS prompt triggered by launching the x86-only iZotope Portal). After that, installd AOT-translates every universal binary it installs — measurably slower installs.
- **Arturia Analog Lab's postinstall copies its whole sound library and blocks the global installd queue for ~10 min**, stalling Softube/NI behind it. Orchestrator: run heavy content installers last.
