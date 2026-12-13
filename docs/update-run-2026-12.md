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

## Run log — part 2 (no-update-app plugins, apps, manual checks)

### Fixed in code
- **Sparkle beta channel**: OBS appcast leads with 33.1.0 tagged `<sparkle:channel>beta`; Plugr reported it as the update for a current 33.0.3. Now default-channel only.
- **Setapp** is an update app: any `-setapp` bundle id. It had 4 updates (OpenIn, CleanShot X, Rocket Typist, Lungo); Plugr knew 1.
- **Xfer freeware**: one shared page, `Name[\s\S]{0,120}?(\d…)` grabbed neighbours' numbers. Verified against the real installers: 8BitShaper 1.06 and DeltaModulator 1.0 = installed. New: multi-capture-group regexes join with dots — `OTT_(\d)(\d)(\d)` → 1.3.7, `DimensionExpander_(\d)(\d)(\d)` → 1.2.4. 8BitShaper/DeltaModulator/DJMFilter publish no version anywhere except inside the installer → link-only. **Future feature: "installer probe" source** — download a small free installer and read its Info.plist.
- **Soundtoys** version field: "5.5.4.18982 Authorization: Crystallizer" → trimmed.
- **u-he AAX** all report "V1.0" → placeholderVersions.
- **Life DAW Recorder** inherited the Life app's source; **Splice INSTRUMENT** changelog stuck at 2.4.17 while 3.3.12 ships → both link-only.
- **VST2-with-VST3 match** missed vendors that put the format in the name (Blue Cat "VST(Mono)" vs "VST3(Mono)").

### Not bugs — Plugr was right, the vendor's app was behind
- iZotope Neutron 5.3 / VocalSynth 2.8 / Trash 1.4 / Neoverb 1.5 released Nov 19; Native Access doesn't offer them yet.
- Stale single-format copies the vendor updaters skipped: ADA Flanger + ENGL E646 AAX (PA), Guitar Rig 7 AAX (NI), AAS Session AAX, OTT VST3/AAX, Serum 2 AAX, elysia phils cascade AU. **Feature idea: "format left behind"** — one format of a product older than its siblings after an update → offer to reinstall or remove that file.

### Process lessons for the connector / orchestrator
- **Installers run as root can't read ~/Downloads (TCC).** Stage in /Users/Shared.
- Many vendor .pkgs include a VST2 choice; after a VST2 cleanup, pass `-applyChoiceChangesXML` to keep them out (Acon, TDR did; Blue Cat ships per-format pkgs).
- **Sparkle apps can be updated by Plugr itself without admin**: download the appcast enclosure, verify `codesign --verify --deep --strict` and that the TeamIdentifier matches the installed app, swap the bundle (done for DaisyDisk, Loopback, Edits). That's the safe core of "Plugr installs it for you".
- Sign-in walls: rekordbox (AlphaTheta), Cradle Hub, Splice, reFX, FLUX, Slate. SoundID Download Manager refuses to start unless the Sonarworks license service is running.
- Image-Line's public installer is 26.2.1 while the manual's What's New lists 26.2.2 (Dec 11) — the manual runs ahead of the download.
- Quitting an app mid-update loses its staged installer (Splice deleted its pkg; the orphaned Installer window then failed "no software found").

## Run log — part 3 (account-gated vendors + "Check manually" pass)

### Installed (two admin prompts, VST2 deselected in every pkg)
Soundtoys 5.5.5 · Cytomic The Glue 1.9.3 / The Drop 1.10.5 / The Scream 1.3.3 · D16 Frontier 1.3.2 · AAS Lounge Lizard / Strum / Ultra Analog Session (reinstalled to refresh 2023 AAX copies) · Tonalic 1.0.4 · DecentSampler 1.48.0 · Polyverse Filterverse 1.2.0 / I Wish 1.2.12 / Manipulator 1.4.9 · Sonnox Inflator 4.04. Every pkg signed + notarized. `_to_delete/install-novst2.sh [--dry] pkg…` is the reusable installer: it reads each pkg's Distribution and deselects choices titled VST/VST2 (or pkg-refs ending -vst/-vst2).

### Fixed in code
- **`com.w` prefix** on W. A. Production swallowed Rocket Typist (com.witt-software) and Acon's installation manager (com.wails.acon-*). Now `com.w.`; Witt Software entry added.
- **Voxengo**: the vendor-prefixed keys ("Voxengo MSED") were link-only while bare twins had the verified regex; the scanner matches the longer key → 5 installed Voxengo plugins at "Check manually". Fixed; all six return the installed build.
- **"Acon AS"** — a third split spelling of Acon Digital, with its own registry entry. Merged.
- **HALO-2 / HALO-2-FX** scanned as developer "Company" — JUCE's default manufacturer string. New DH Plugins entry. (Worth a general rule: treat "Company"/"yourcompany" as no developer.)
- **CHORDS Pro read the original CHORDS changelog** (1.0.0 → 1.0.2, a 2022 fix for another product). Cause: a matched key with no URL loses to a sibling key that has one — the 2026-10-20(i) "prefer a sourced match" rule. It's right for format spellings, wrong when the sibling is a different product. Fix: give the real product its own (link-only) URL.
- **MiniMeters CLAP** reports `1.0.29\`` (stray backtick) — saneVersion strips trailing punctuation.
- **New Sonic Arts** reports 1.0.0 on every plugin (Vice 2 at "1.0.0" is impossible) → placeholder.
- "Remove Soundtoys" → not update-checkable.

### Vendor findings
- **W. A. Production serves a stale Puncher 2 Lite.** Page: "New Features in version 2.1.0 — Apple silicon native". Download: "Release 2.0.0", x86_64 only, byte-identical to what's installed. Plugr's outdated flag is correct. Reported to Josh (works there).
- W.A. trial installers are the full installers (Josh) — no account needed for updates.
- **Public, versioned installer indexes** (good future sources): `d16.pl/downloads` (`Frontier-1.3.2.dmg`), `sonnox.com/installers` (`Oxford_Inflator_Native_v4.04.0`), cytomic.com homepage (`TheGlue_v1.9.3_Mac.dmg`), AAS support page (`lounge-lizard-session-4-v445-mac.zip`), Polyverse `/update` ("Current versions:" block). A filename regex is sturdier than prose.
- **Polyverse** emails download links to the purchase address (form on /update); the CDN refuses curl's default UA.
- **DecentSampler**'s free-download form redirects to a public CDN URL with no email needed.
- **itch.io (MiniMeters)**: Cloudflare blocks the embedded browser; the purchase email's key link works in a normal browser.
- **Venomode Pivot**: no Venomode account (bought elsewhere); the site only offers a demo build. Skipped.
- **Newfangled EQuivocate** 1.15.5 exists (installed 1.14.4) — Wix renders the version as "1 .1 5.5", unparseable; Eventide account install.
- **Tailorednoise** page is stale (lists 1.3.0/1.4.0; installed 1.3.1/1.4.1). **GForce** release page has dates, not versions. **Element** (Kushview) plugin reports 1.46.6 while GitHub releases are tagged 1.2.0 — different numbering, keep link-only.

### After the rescan + check (release build 1.0.36 on the mini)
- Outdated: **1,819 at the start of the day → 340**. Of what's left: iZotope 143 (Native Access not offering the Nov releases yet), MiniMeters 28 (waiting on itch.io), Cradle 24 (Cradle Hub needs a pass), Sonarworks 11 (license service), plus the cases below.
- **"Installed the latest and it still says outdated" has three different causes, all seen today:**
  1. *Vendor serves an old build under a new label.* Polyverse "I Wish v1.2.12" / "Manipulator v1.4.9" dmgs install bundles that report 1.2.11 / 1.4.8 with 2021 timestamps; W.A. Puncher 2 Lite (2.0.0 served, 2.1.0 advertised).
  2. *Vendor didn't bump one format.* AAS Session 4.4.5 installers reinstall the AAX, and its plist still says 4.4.2.
  3. *Plugr reading the wrong product or garbage* (CHORDS Pro, Voxengo AAX "2.7", MasterCheck "7.1.4" — the last two were June bulk-discover user sources shadowing a good registry entry; cleared from the cache with tools/clear-user-sources.py).
  **Feature idea — post-install verification:** after Plugr (or the connector) runs the vendor's current installer, re-read the bundle; if the version didn't move, record "the vendor's latest installs as X" and stop flagging it, instead of nagging forever. That covers 1 and 2 automatically; 3 stays a registry job.
- **A deselected installer choice didn't hold once.** Cytomic The Scream reinstalled its VST2 even though choice_2 ("VST") was deselected and the installer log says the changes file was applied; The Glue and The Drop, with identical Distribution files, respected it. Lesson for any automated install: verify the filesystem afterwards, don't trust the choices file.
- The running app is the release build, so today's registry/code fixes (Soundtoys "Authorization:" suffix, u-he V1.0, Xfer, Voxengo keys, CHORDS Pro) only show after the next release.

## Run log — part 4 (account items + "Check manually" by hand)

### Installed
AAS Player 2.0.2 (from the AAS account's custom installer — `.aaspkg` is a zip whose `Setup.pkg` runs `installer` on its bundled pkgs; the GUI "AAS Installer Tool" silently quit, the CLI path worked) · EQuivocate 1.15.6 (public installer behind eventideaudio.com/downloads/equivocate-installer-for-mac) · Acon Mastering Suite 1.5.7 (Limit/Dither 1.0.58→1.0.75, Dynamics/Multiband 1.0.57→1.0.74, Verberate 2 → 2.5.10) · Verberate Immersive 2 → 2.5.10 · DeFilter → 1.2.41 · Modalics Beat Scholar 1.5.0 → 1.6.2 · GForce: everything the new GForce Installer flagged (Axxess 1.1.1, impOSCar3 1.1, M-Tron Pro IV 1.1, Minimonsta2 1.3, MkII 1.3, DMX 1.2, OB-1 …). Sonarworks license service was not loaded (enabled in launchd but never bootstrapped) — `launchctl bootstrap system` fixed it; SoundID Download Manager still reports "Connection failed".

### Plugr can now see these (registry)
- **Modalics: their plugins' own version API** — `copy-protection-server-…run.app/getVersion?product=<Name>` → `{"version":"1.6.2"}`, found as strings in the plugin binary, no auth. All 7 products.
- **EQuivocate**: Wix splits the version into spans; `render: true` reads "1.15.5 (11/8/2026)".
- **Acon**: product pages embed installer filenames (`Verberate2_macOS_2_5_10.pkg`); multi-group regexes, `versionPick: max` where a page lists two lines.
- **Cradle**: `versionPick: max` (Nuclino notes append new versions at the bottom).
- **GForce has an update manager now ("GForce Installer", com.gforce.GForceInstaller)** → registered as the companion. Its product API needs a login token, so versions stay companion-managed.
- **Technique worth keeping: `strings` on a plugin binary finds the vendor's own update-check endpoint** (Modalics getVersion, Newfangled pluginVersion.php, Cableguys update?product=…, Kushview EDD get_version). Two of four were usable without auth.

### Not fixable from here
- **Cradle Hub serves the old build**: lists God Particle 1.2.5 / Prince 1.1.4 / Spirit 1.0.4 / Orion 1.2.2 as installed; files are 1.2.4/1.1.3/1.0.3/1.2.1 with 2022–2025 signatures. Uninstall + reinstall through the Hub put back the byte-identical July 2024 binary.
- Xfer (Serum 2 AAX still 2.0.24) and itch.io sit behind Cloudflare checkboxes — the user has to sign in.
- W. A. Production (33 link-only) — pages carry no versions; trial installers are the full ones but need a session. Josh works there.
- AIR (bundled with Pro Tools), McDSP, Minimal Audio (Cloudflare API), Sessionwire (app stuck loading), Tailorednoise (page older than installed), Kick 2 (403), REW (on a 5.40 beta) — left as links.
- Venomode: account on a dead email (Josh); he may remove their plugins.
