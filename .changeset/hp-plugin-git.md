---
"agent-maturity-compass": minor
---

`amc skills add-plugin --git <https url> --commit <40-character commit id>` fetches a Claude Code plugin at one pinned commit (HP-30). A person at an interactive terminal types the host to confirm it; an AI agent's process and a workspace in agent mode are refused. Only https URLs without credentials are accepted. The system git runs with an argument list, a fresh environment and hooks, filters, LFS, symbolic links, submodules, credential helpers, redirects and every other protocol turned off. The fetched commit must match exactly, and a tree holding a link, a submodule, more than 256 files or more than 2 MiB is refused before checkout. Nothing is installed or run. The tree then goes through the local-folder path, and its skills wait for review. `amc skills list` and the signed skill discovery row show where a fetched plugin's skills came from. Implemented but not tested, and never fetched from a real remote.

freeze-exception: SH-EXT — new --git and --commit options on the existing amc skills add-plugin command.
