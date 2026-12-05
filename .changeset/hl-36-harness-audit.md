---
"agent-maturity-compass": minor
---

New command `amc harness audit [--model <id>] [--json]` prints findings about a folder's agent setup, each critical or recommended: an instruction file the loader leaves out, two loaded instruction files that differ, `CLAUDE.md` without `AGENTS.md`, loaded instruction bytes over a quarter of a catalogued model's context window (with `--model`, estimated as bytes divided by 4), no signed `afterEdits` checks, commands in the instruction files the tools policy does not refuse, a folder not trusted on this machine (so those commands were not checked), no `PROGRESS.md`, and no `docs/decisions` folder. It exits 0 with no critical finding, 1 with any, and 2 when the folder cannot be read or `.amc/tools.yaml` does not verify. It changes no file in the workspace and runs no check command.

freeze-exception: SH-OBS — `amc harness audit` is the one new command path HL-36 adds; it reads the setup the harness record already names and writes nothing.
