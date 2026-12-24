---
"agent-maturity-compass": minor
---

The settings page makes a copy of the workspace with one button. An owner types a password, and AMC writes a locked copy into the folder `AMC copies` in the home folder, opens it again and says whether every file in it reads back. The page also says when the last copy is too old.

The same page sets how long the words of chats and calls stay, when records move into the archive, and how long the notes of checks stay. It names the law or the organisation that asks for more days, counts what would go, and tidies up only after a second press. The settings are `records.words-days`, `records.archive-days` and `records.checks-days`.

"Do not delete" keeps everything here, or one chat, while a case is open. The page shows what is held, why, by whom and since when. Whoever placed it cannot end it as long as there is another owner. A hold on one chat no longer blocks every deletion in a folder without a tenant, and a hold no longer stops new copies.

New routes under `/api/v1/keeping` for the owner who is signed in at this computer. `docs/BACKUPS.md` explains them.
