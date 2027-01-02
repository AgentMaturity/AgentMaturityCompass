---
"agent-maturity-compass": minor
---

The new page **What leaves this computer** and `amc leaves` show every way out that AMC has, as it is set up now: your AIs, the sites that agents may reach, tool programs, messages, traces, a database for the records, a second signer, add-ons from an address and the look for a newer version. Owners and auditors also see what went out in the last 30 days, counted from the signed records. AMC sends nothing to its maker. `docs/WHAT_LEAVES.md` explains it.

**What changed here** in the settings and `amc settings history` list who changed which setting of the workspace, from what to what, from signed notes that AMC checks. The record of such a change now says the same.

**Evidence** starts with the records of today while there is no case file.

The page **Keys for signing** says in one sentence who signs the records. Owners and auditors see each key with its use and age, and save its public half to give to somebody who checks.

**Save a summary** on the page Evidence and `amc evidence summary` make one readable page about some days: decisions, refusals, changes and what went out, without words of chats. `docs/EVIDENCE_SUMMARY.md` explains it.

**Reach only the AIs** (`privacy.only-ais`) is one switch for the workspace. AMC then refuses sites, tool programs on other computers, messages, traces, add-ons from an address and the look for a newer version. `docs/WHAT_LEAVES.md` says what stays open.

`amc settings list --weaker` shows which settings of the workspace make AMC less strict than it came. `amc settings list --at 2026-12-01` shows how they stood at the end of a day, from the signed notes. `--json` now works for `amc settings list`, `get` and `history`.

**Save my things** in the settings and `amc me save` give a person their own chats, the sentences about them and their settings as one zip. Private chats are not in it.

freeze-exception: SH-UI - `amc leaves` Show what AMC sends out of this computer, and to whom.
freeze-exception: SH-UI - `amc settings history` Show who changed the settings of this workspace.
freeze-exception: SH-UI - `amc evidence summary` Save one readable page about what happened on some days.
freeze-exception: SH-UI - `amc me save` Save your chats, the sentences about you and your settings as one zip.
