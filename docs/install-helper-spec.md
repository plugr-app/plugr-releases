# Plugr install helper — spec (Josh: "we absolutely need to build this in", 2026-12-13)

## Why
The Dec 2026 update run needed Josh's admin password ~8 times (every batch of vendor .pkg installs) plus one more to move plugins to the Trash. Every one of those was Plugr-driven work on vendor-signed packages. GForce Installer shows the pattern already works on macOS: it registers a privileged helper (`com.gforce.InstallHelper`) once and installs without asking again.

## User experience
- First time Plugr needs to install something: one sheet — "Let Plugr install plugin updates without asking for your password each time?" → macOS shows its own approval (System Settings → General → Login Items & Extensions → "Allow in the Background"). One click.
- After that: "Update all" runs end to end. Plugr shows a queue (download → verify → install → re-read the bundle), never a password prompt.
- Off switch in Preferences ("Install updates without asking") that unregisters the helper.
- Declined or turned off → today's behaviour (one admin prompt per batch).

## Architecture
- **Helper:** small Swift executable `PlugrInstallHelper` in `Plugr.app/Contents/MacOS/`, plist `co.plugr.installhelper.plist` in `Contents/Library/LaunchDaemons/` (`BundleProgram`, `MachServices`, `AssociatedBundleIdentifiers = co.plugr.app`).
- **Registration:** `SMAppService.daemon(plistName:)` `.register()` / `.unregister()` / `.status`, called from a tiny Swift CLI bundled with the app (Electron has no API for it) or a native node addon.
- **Transport:** XPC Mach service. The helper checks every connection's code signature (audit token → `SecCode`) requires Plugr's Developer ID team `C9G97WCSS3` and bundle id `co.plugr.app`; anything else is rejected. (`setCodeSigningRequirement` on macOS 13+.)
- **Commands — a closed list, nothing generic:**
  1. `installPackage(path, choiceChangesXML?, expectedTeamID)` — refuse unless: the path is under the app's own staging dir, `pkgutil --check-signature` passes, `spctl --assess --type install` says notarized, and the signing team matches `expectedTeamID` (from the registry; e.g. Soundtoys' team for a Soundtoys pkg). Then `installer -pkg … -applyChoiceChangesXML … -target /`. Streams progress.
  2. `trashPluginBundle(path)` — only paths inside the five plug-in roots (`/Library/Audio/Plug-Ins/{VST,VST3,Components,CLAP}`, `/Library/Application Support/Avid/Audio/Plug-Ins`) and only bundles of those extensions; moves to the console user's Trash with a timestamped name. Replaces today's osascript `with administrator privileges` fallback in `shell:trashItem`.
  3. `copyAppBundle(src, dest)` for Sparkle-style app swaps into /Applications — same signature + team check against the installed app.
- **No** shell passthrough, no arbitrary paths, no network access from the helper — the app downloads; the helper only verifies and installs.

## After every install (lessons from the run)
- Re-read each touched bundle's version and architectures; report what actually changed.
- Check the filesystem for formats the user removed (Cytomic The Scream put a deselected VST2 back once) and offer to remove them again.
- installd is serial: one queue, heavy content installers (Arturia Analog Lab) last.

## Build & test notes
- SMAppService only works for a properly signed app; dev builds (`app.isPackaged === false`) keep today's prompt path. Test with a locally signed build on the laptop (`Mac14,2`), not over SSH (keychain).
- electron-builder: `extraFiles` for the helper + plist, hardened runtime, the helper signed with the same identity; notarization covers it.
- Ties into the Claude connector (`docs/mcp-connector-spec.md`): the connector asks Plugr to install; only Plugr talks to the helper.
