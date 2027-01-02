---
"agent-maturity-compass": minor
---

When an owner invites you or resets your password, choose your own password at the next sign-in. This works in the browser and the terminal. Your decisions count once you set your password.

**People and roles** shows who still needs a password. The record names who issued the first password and when the person chose their own. Invitations say which computer can open the link. The sign-in page explains how to recover a forgotten password.

When removing the last other person, an owner sees how this affects future changes to agent plans. In a script, `amc user revoke <name> --yes` confirms that decision.

freeze-exception: SH-UI - `amc user revoke --yes` confirms removal of the last other person in a script.
