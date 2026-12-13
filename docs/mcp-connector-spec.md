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
