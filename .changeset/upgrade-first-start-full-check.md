---
"agent-maturity-compass": patch
---

The first SQLite session start on a machine after the upgrade authenticates the whole history once: on a 50,001-row store that took 8.1 to 11.8 s in measurements (about 8 s per 50,000 rows, more on a loaded machine). Later starts check only the rows written since the last one, and a full check runs again when the last full pass on that machine is older than 24 hours. A store copied to another machine gets one full check there, and a workspace with a provider-bound `ledger-row` or receipt key takes the full check at every start. Set `sessions: { startAuthentication: full }` in the signed `.amc/amc.config.yaml`, or `floor.sessions.startAuthentication: full` in the organisation floor, to run the full check at every start.
