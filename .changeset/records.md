---
"agent-maturity-compass": minor
---

The settings page makes a copy of the workspace with one button. An owner types a password, and AMC writes a locked copy into the folder `AMC copies` in the home folder, opens it again and says whether every file in it reads back. The page also says when the last copy is too old.

The same page sets how long the words of chats and calls stay, when records move into the archive, and how long the notes of checks stay. It names the law or the organisation that asks for more days, counts what would go, and tidies up only after a second press. The settings are `records.words-days`, `records.archive-days` and `records.checks-days`.

The page lists the copies of this workspace. "Try it" opens one and compares every file, and `amc backup open` takes the files out of a copy into a new folder to read them, on this or another computer.

AMC can make a copy by itself every day or every week while it runs. It reads each one back, keeps as many as you choose and deletes only copies that it made this way.

`amc backup create` needs no options any more. It asks for a password, picks the name and reads the copy back. `amc backup verify` and `amc backup restore` ask a person at a terminal for the password too.

"Do not delete" keeps everything here, or one chat, while a case is open. The page shows what is held, why, by whom and since when. Whoever placed it cannot end it as long as there is another owner. In a folder without a tenant a hold on one chat counts for that chat alone. New copies can be made while something is held.

The page says whether stored words are locked, how old their key is, what a power cut can take, and where the records are. A button makes a new key for new words.

Requests of people for their data stand on a list with the day they are due and the next command. `amc vault dsar list` shows the signed ones as well.

A person can let the words of their closed chats go after 7, 30 or 90 days (`list.words-go-after`). This counts for accounts of this AMC that are active.

A lock on words, notes or copies is off only when an owner signed `.amc/ops-policy.yaml` like that. Until then AMC keeps the lock on and names the command `amc ops sign`.

New routes under `/api/v1/keeping` for the owner who is signed in at this computer. `docs/BACKUPS.md` explains them.

freeze-exception: SH-UI - `amc backup list` List the copies of this workspace on this computer.
freeze-exception: SH-UI - `amc backup open` Take the files out of a copy into a new folder, to read them.
freeze-exception: SH-UI - `amc backup try` See whether a copy of this workspace opens and is whole.
