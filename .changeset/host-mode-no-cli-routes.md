---
"agent-maturity-compass": major
---

Host mode (Studio started with `AMC_HOST_DIR` set to a host folder; `amc up --demo` also runs in host mode) no longer offers Studio's CLI bridge. This is a breaking change for anyone who used it through the host router: every `/cli` path of a workspace (`/w/<id>/api/cli/...` and `/w/<id>/cli/...`) now answers 404 to every workspace role and to a host administrator; a caller signed in to the workspace gets the same answer as for an unknown path. A bridged command can name any folder and runs as the host's operating-system user, and a workspace owner is an owner of one workspace only. Run such commands in a terminal on the host instead.

In host mode the console's "Run baseline" and "Run the full score" also answer 404 with a sentence that says to run the score from a terminal in the workspace folder, and a `/w/<id>/` console shows a note with the same instruction in place of the buttons (the view-only demo keeps its greyed-out buttons and its own view-only line). These runs use Studio's whole environment, which in host mode every workspace shares. A single-workspace Studio (`amc studio start` or `amc up` with `AMC_HOST_DIR` unset, and without `--demo`) is unchanged.

`docs/SECURITY.md` now states host mode's limits: every workspace runs in one process under one operating-system user, the host database has no tamper-evident integrity check, the `host.db.sha256` file is not a security control, and a process per tenant is proposed and not built.
