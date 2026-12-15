# Plugr for Claude

Ask Claude about every plugin and music app on your Mac. This plugin connects Claude to [Plugr](https://plugr.co), the plugin manager for music producers, so Claude can answer questions from your real library instead of guessing: which plugins are out of date and which update app installs them, which plugins your Ableton, Logic and FL Studio projects actually use, what you can clean up, and what's missing.

Claude can also do the busywork: rescan plugins after you update them, check for updates, ignore paid upgrades you don't want, mark favorites, tag and categorize plugins, and give projects tags, statuses and ratings. It never deletes, moves or installs anything.

## Requirements

- macOS 12 or later with the [Plugr app](https://plugr.co/download.html) installed and open.
- Plugr's Claude connector needs an active Plugr license or trial. The free 14-day trial includes it.
- Node.js on your Mac (Claude Code includes it).

The connector talks only to the Plugr app running on the same Mac, over a local connection protected by a token that Plugr writes to `~/Library/Application Support/plugr/`. Nothing goes over the internet to Plugr.

## Examples

- "Which of my plugins have updates, and which app do I install each one with?"
- "I just ran Native Access. Rescan those plugins and tell me what's still out of date."
- "What reverb plugins do I use most across my projects this year?"
- "Which plugins do my projects use that aren't installed anymore?"
- "Find duplicates and old versions I can clean up, and tell me if any project still uses them."
- "Ignore the RX 12 upgrade, I'm staying on RX 11."
- "Tag Pro-Q 4, soothe2 and Ozone 12 as 'mastering'."

## Tools

Read only: `get_summary`, `list_updates`, `list_update_apps`, `get_plugin`, `explain_status`, `find_cleanup`, `list_plugins`, `project_usage`, `usage_by_type`, `list_projects`, `get_project`, `missing_plugins`.

Change Plugr's own data or open something (never files on disk): `rescan_plugins`, `check_updates`, `scan_library`, `ignore_update`, `set_plugin_info`, `set_project_info`, `open_update_app`, `open_page`, `reveal_in_finder`, `show_in_plugr`.

## Privacy Policy

Full policy: https://plugr.co/legal/privacy.html

- **What it reads:** the plugin, app and DAW-project details stored in the Plugr app on your Mac (names, developers, versions, update status, tags, which projects use which plugins), and only the parts Claude asks for to answer you.
- **Where it goes:** the connector runs on your Mac and talks only to the Plugr app on the same Mac. Plugr's answers become part of your Claude conversation, so they reach Anthropic under [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy). The connector sends nothing to Plugr or anyone else.
- **What it stores:** nothing of its own. Changes Claude makes (tags, ignored updates, project statuses) are saved in Plugr's local library on your Mac, where you can see and undo them.
- **Third parties:** none besides the AI provider you chose to connect.
- **Retention:** the connector keeps no data. Plugr's library stays on your Mac until you delete it.
- **Contact:** hello@plugr.co

## Support

Help center: https://plugr.co/support/ · Email: hello@plugr.co
