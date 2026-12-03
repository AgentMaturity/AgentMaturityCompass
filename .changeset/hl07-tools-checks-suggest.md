---
"agent-maturity-compass": minor
---

New command `amc tools checks suggest` (with `--json` and `--write`). It reads `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml` and `Makefile` at the folder's root, skipping a symlink or a file over 256 KiB, and prints checks to add to `tools.afterEdits.checks`, with commands from a fixed table in AMC (for example `npm run test` for a script named `test`, `pnpm` or `yarn` when their lock file is there). A `package.json` script is proposed only under the names `typecheck`, `lint`, `test` and `build`; its text is printed, escaped and cut at 200 characters, and is not used. Each proposal says whether the signed `bash` entry's command checks refuse it. By default nothing is written. With `--write`, at a terminal only, the person types the ids to add or `all`; AMC adds them to the verified `.amc/tools.yaml`, keeping comments and other keys, and signs it. It refuses when the file is missing or does not verify, when an id exists, when the list would pass 8, or when the merged list would not load.

freeze-exception: SH-TOOLS — amc tools checks and amc tools checks suggest (HL-07)
