# Plugr ⇄ Claude connector — spec (draft, 2026-12-13)

Written during the first Claude-driven update run on Josh's mini, from what Claude actually needed and didn't have.

## Shape
- A **local MCP server** (stdio) shipped inside Plugr.app, packaged as an `.mcpb` the user installs with one click from Plugr → Preferences → "Connect to Claude".
- It reads Plugr's data through the **running app** (small localhost IPC / unix socket opened by main.cjs, token-authenticated), not by reading `library-cache.json` directly — the cache lives in a macOS-protected folder and is only consistent through main's write chain.
- If Plugr isn't running, tools return a clear "open Plugr" error (or launch it).
- Directory listing: local MCPB is no longer accepted standalone — ship it inside a **plugin** when we submit. Requirements: privacy policy section, `readOnlyHint`/`destructiveHint` on every tool, all tools tested.

## v1 — read-only (the pre-launch target)
| Tool | Returns | Why (from the run) |
|---|---|---|
| `get_summary` | counts per update bucket, per companion, disk free, last scan/check time | first thing Claude needed; scan staleness caused the fake "538 Melda updates" |
| `list_updates({companion?, developer?, bucket?})` | rows: name, dev, formats, installed → latest, source, companion, ignored flags | the plan for the whole run |
| `list_companions` | companion name, installed?, runnable (arch/Rosetta), items, updates, sign-in-needed hint | iZotope Portal turned out unlaunchable |
| `get_plugin(id or name)` | everything Plugr knows, incl. which projects use it | |
| `explain_status(id)` | human sentence: why outdated/failed/manual, which key matched, user-vs-registry source | the list view never says *why* |
| `find_cleanup({kind})` | duplicates, old versions, **format leftovers** (VST2 w/ VST3 twin not used in any project), Intel leftovers | Josh asked for disk help mid-run; Plugr was the only tool that could answer safely |
| `project_usage(plugin)` | projects using it, by format | |

## v2 — actions (destructive ones gated by Claude's own confirmation flow + `destructiveHint`)
- `rescan({ids? | companion?})` — targeted rescan (exists as `library:rescanItems`), plus "everything a companion manages".
- `check_updates({ids?})`
- `open_companion(name)` — Claude then drives it with computer use where available.
- `ignore_update(id, mode)` / `mark_current(id)` / `save_source(id, url, regex?)`
- `move_to_folder(ids, dest)` — for format cleanup; **move, never delete**.
- `submit_community(...)` — opt-in only.

## Things the run taught the orchestration layer
1. **One companion at a time.** macOS `installd` runs packages serially; parallel companions just queue (Softube's 100 pkgs blocked NI/Arturia/KORG).
2. **Expect a self-update + password per companion.** Softube, Arturia, XLN, reFX, Splice, UJAM, Waves, NA all updated themselves first.
3. **Some need a sign-in** (FLUX, Splice, reFX, Slate CAH). Claude can't do those; the connector should say so up front and batch them for the user.
4. **Pre-flight disk check.** Updates temporarily need tens of GB (staged downloads + Time Machine local snapshots keep the old bundles). Mini went 37 → 12 GB free.
5. **Rescan after each companion** and diff, so the user sees "Softube: 100 → 0".
6. **Companion apps are ground truth for "latest".** Where Plugr's scraped version disagrees with what the companion offers (Kontakt 8.12 vs 8.15.2, Massive X 2.0.1 vs 1.7.2), log it as a registry bug.

## Josh's ask (2026-12-13): stop the password grind

During the update run Josh typed his Mac admin password ~8 times and signed in to ~10 vendor sites/apps. Two separate problems, two separate fixes:

**1. Vendor logins → a local credential vault in Plugr.**
- Stored in the **macOS Keychain** (optionally the iCloud Keychain so it follows the user to their other Macs). Never sent to Plugr's servers, never readable by Claude or the connector. The connector can only ask Plugr "update X"; Plugr does the sign-in itself.
- Plugr signs in on the user's behalf only where that is something the vendor offers to its own users: a vendor web account (Plugr's own embedded browser, autofilling from the Keychain, user-visible), or a companion app that keeps its own session (most do — Native Access, Arturia SC, Softube Central stayed signed in all day).
- Hard limits: no CAPTCHA/Cloudflare solving (itch.io, Xfer both showed one), no 2FA bypass — those fall back to "Plugr opens the page, you click once".
- Good first targets from today: vendors that email download links to the purchase address (Polyverse), vendors whose account page lists installers with versions (AAS, Tonalic, W.A.), and vendors with public installers (D16, Cytomic, Sonnox, Acon, Eventide/Newfangled, Modalics, DecentSampler) — the last group needs no login at all.

**2. The admin password → a privileged helper, approved once.**
- Every pkg install needs root. Ship a small signed helper (SMAppService daemon) that the user approves once in System Settings; after that Plugr can run `installer` for **vendor-signed, notarized packages only** (verify `pkgutil --check-signature` team ID against the registry's expected team before handing it to the helper) without asking again.
- Batch installs anyway: installd is serial, and one queue is easier to watch and to verify afterwards (today one installer re-added a deselected VST2 — always check the filesystem after).
