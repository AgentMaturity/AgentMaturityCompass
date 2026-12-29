---
"agent-maturity-compass": minor
---

**Settings**, **This computer** says what is wrong. **Check this AMC** lists each thing that needs a look in a plain sentence, with the command that helps. `amc doctor` prints the same sentences first.

An owner can press **Repair this AMC**. AMC closes files with secrets to other people, adds a missing `.gitignore` and makes a new short-lived pass for starting AMC when the old one does not check out. It lists what it will do first and keeps a signed record. `amc doctor-fix` does the same and lists it with `--dry-run`, together with the folders, broken links and cache files that it also tidies. A pass that ended after its hour is no fault. New route: `/api/v1/computer/repairs`.

**Make a report** gives an owner one text for somebody who helps: the versions, what the check found and the end of the log. AMC takes out what looks like a key, a password or a sign-in link, shows the text first and sends it nowhere. `amc doctor --report` prints it. New route: `/api/v1/computer/report`.

**Look for a newer version** asks `github.com` for the number of the newest release, only when an owner presses it, and shows the command that installs it. AMC installs nothing by itself. `amc update` does the same. New route: `/api/v1/computer/newer`.

**What is new** and `amc changelog` say in plain words what each version brought. The words ship with AMC and need no connection.

**Help** in the menu under your name has the guide, the words of AMC, an example with made-up data for the owner, what is new and the way to a report. Everybody finds it, on every page.

The check also says when the disk gets full, before AMC cannot save any more, and when other accounts on the computer can open a file with secrets.

The example with made-up data goes on where you left it, also in another tab or after you closed the first one.

**Leave AMC** and `amc uninstall` list the steps for taking AMC off a computer, and each folder that stays behind with its size. AMC removes nothing itself. New route: `/api/v1/computer/leaving`.

In the chat in a terminal, `/doctor` checks this AMC, `/bug` (also `/feedback`) makes the report and `/changelog` (also `/release-notes`) says what is new. None of them goes to the AI. `amc … | head` no longer leaves a file about a crash.

freeze-exception: SH-UI - `amc update` Ask whether there is a newer AMC, and say how to get it.
freeze-exception: SH-UI - `amc changelog` What is new in this AMC, in plain words.
freeze-exception: SH-UI - `amc uninstall` Say how to take AMC off this computer, and what stays behind.
