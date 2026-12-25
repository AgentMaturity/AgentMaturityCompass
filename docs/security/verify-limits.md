# What verify can show, and what it cannot

`amc verify`, `amc verify all`, `amc evidence verify`, `amc session verify` and `amc agent-loop verify` read a workspace offline. This page says what a passing result establishes about the evidence ledger, and which changes to a workspace those commands do not detect. Studio's verdict on a native task runs the same ledger checks. This page describes the ledger checks only; the other checks of `amc verify all` are listed in the [verifier inventory](verifier-inventory.md).

## Who this is about

The case that matters here is a person or process that can write the workspace files and holds no signing key. Such a writer can remove rows from the ledger file and can delete files under `.amc/`. It cannot sign a ledger row, a checkpoint or a repair receipt.

Someone who holds the workspace's signing keys can rewrite and re-sign the whole history. No check inside the workspace detects that. Only a record kept outside the workspace does: see [Public anchoring](../PUBLIC_ANCHORING.md).

## What a passing result establishes

- Every row in the ledger is signed, and each row links to the row before it. A row that was changed, or removed from between two rows that remain, fails verification.
- Every sealed session ends where its signed seal says it ends.
- The ledger agrees with its own signed checkpoints, when the workspace has any ([Trusted time](../TRUSTED_TIME.md) describes checkpoints). Verify reads the newest checkpoint and checks three things:
  - the ledger still holds the row that checkpoint names as its head;
  - the number of rows up to that head is the number the checkpoint committed to;
  - every checkpoint that the ledger itself records (a timestamped checkpoint leaves a signed row) still has its file.
- When this machine has recorded where the evidence ended (the head record in AMC home, see [Session resume](../SESSION_RESUME.md)), the ledger is not shorter than that record.

If one of the checkpoint checks fails, every verify command fails with exit code 1, on every machine, and the message starts with "Signed ledger checkpoints:". The scheduler signs no further checkpoint over that ledger and says so once in Studio's log. Evidence rows are still written, so recording does not stop during an incident.

The line “Public log anchor: verified” requires both a valid local receipt and a ledger containing the anchored head. A valid receipt for a missing head produces an `INVALID` result. AMC also reports invalid receipts and distinguishes them from an unanchored workspace where no log is configured or no receipt was verified.

## What verify says about the end of the evidence

On a machine that holds no head record for the workspace, verify prints one sentence that starts with "Evidence end:" when the workspace has a signed checkpoint and the ledger agrees with it. Where this machine's head record is checked, verify reports against that record instead and adds no such sentence.

- With a verified public log anchor, the report names the checkpoint, the log and the position K of the checkpoint's head among the T events currently in the ledger. The available receipts do not cover any later rows. Even if K equals T, those receipts cannot establish whether events once followed the checkpoint.
- With checkpoints and no verified public log anchor, it says that the checkpoint is signed with the workspace's own key and kept in the workspace. It is not an outside record, and it proves nothing about the end to a reader who doubts the workspace.

The sentence speaks of "the newest public log anchor this workspace holds". Verify works offline and never asks the public log. If a newer anchor was made and its files were then removed, verify cannot see it.

## What verify does not detect

1. **Rows removed after the newest checkpoint's head.** Whole sessions at the end of the ledger can be removed and the remaining rows still link correctly. On a machine that holds no head record for the workspace, verify passes. The "Evidence end" sentence states how many rows no outside record covers.
2. **Rows removed together with the checkpoint and anchor files that name them.** The workspace then reads as an older, consistent state. Verify alone does not detect that. Only a record outside the workspace does: this machine's head record, or a public log entry that someone compares with the workspace.
3. **A checkpoint written by an earlier version over a ledger that had already lost rows.** A checkpoint commits to the ledger it saw. Earlier versions did not refuse to sign in that state.
4. **Session logs kept outside the SQLite ledger.** Checkpoints commit to the SQLite ledger only. With a JSONL session log or a PostgreSQL session store, verify prints a note that the log was not compared with the checkpoints. If the SQLite ledger itself is missing while checkpoint files remain, verify fails: those checkpoints describe a ledger the workspace no longer holds.
5. **Exported copies.** An evidence bundle or a certificate carries a copy of the ledger and no checkpoint files, so verifying the copy does not include the checkpoint comparison.
6. **Commands that write.** Starting, continuing, resuming or forking a session, compacting a session and withdrawing a queued message each check the ledger before they write and do not run the checkpoint comparison, so that recording can go on. Run a verify command to get the comparison.

## When verify fails with "Signed ledger checkpoints:"

- If the folder was moved or renamed so that its path names another workspace ID, AMC says so and names the old one. See "A folder that was moved or renamed" below.
- If you moved a workspace, AMC can suggest its original folder when the signed checkpoints identify a different workspace ID. It checks whether the signer is trusted for that purpose before suggesting a location. A missing suggestion does not confirm the folder is correct. Compare the ID with your original records before recovery.

- If a backup holds the missing rows, restore them. The default backup includes `.amc`, so it holds the checkpoint files too.
- If the rows are lost, `amc verify --repair` shows a plan and `amc verify --repair --apply` carries it out: the ledger, its signed checkpoints and its public log anchors move together into `.amc/quarantine/<id>/`, and a signed receipt lists each file with its digest. Nothing is deleted. The next checkpoint starts a new chain at sequence 1.
- Earlier repairs may have left checkpoints for an archived ledger. Preserve the original evidence and inspect the plan before accepting a new archive. Archiving starts a new chain. It cannot recover missing events.
- After the archive, AMC starts a new evidence ledger. Its first record and the transparency log both name the archive (`EVIDENCE_STORE_ARCHIVED`). The way back to a full check that passes has three steps:
  1. Run `amc session accept-head --reason "<why>"` yourself in a terminal. This machine still remembers where the archived evidence ended.
  2. Run `amc verify all`. The transparency-log check passes and names the archive. Optional parts that were never set up read SKIP, because the archived ledger was the second record that showed it.
  3. If the result is INCOMPLETE because of `passport-policy-signature`, run `amc passport init`, then `amc verify all` again.
- The full check still finds a ledger that was replaced after the repair: the transparency log names the newest archive, and the ledger has to name it too. If someone puts the archived ledger back, the check shows a warning that names the archive.
- A4 projects are stored in the ledger. The projects from before the archive are in the archived ledger. The full check gives their number and says that it did not check them.
- An archive that an earlier build made has no such pair of records. The transparency-log check keeps failing there, with "the records disagree". Keep the archive and the transparency log for the workspace owner to compare.
- A repair receipt path is a hint. The report gives the number of possible receipt files and the alphabetically last path. It does not check their content, signatures or dates. Check the receipt against the archived bytes and your trusted signing key before relying on any recovery history.
- After a repair archive, a public log may still hold entries for checkpoint numbers of the archived ledger. A new checkpoint with the same number has a different digest. A reader who compares the log with the workspace needs the repair receipt to tell the two chains apart.
- A workspace whose ledger key is held by a key provider keeps a signed delegation. If the key was bound after a checkpoint existed, the delegation names the newest checkpoint at that time and the ledger row that was the head then. After a repair archive that checkpoint file is in the quarantine folder, so the checkpoint checks fail with "malformed or do not verify" and no new checkpoint is signed. The restarted ledger no longer holds the head the delegation names either, which fails verify for a second reason. There is no supported way out for this case yet.
- A checkpoint records its workspace ID. AMC takes this from the first valid folder name directly after the last `workspaces` segment of the path. Other paths use the default ID. Moving a copy to a path that names a different ID makes verification fail. AMC names the original ID only when the checkpoint signatures verify under that ID and the newest event hash and position match the ledger. Later records can still be missing. Confirm the ID against a trusted record and verify a copy at the original path with the original monitor key before deciding on any repair.

## A folder that was moved or renamed

A workspace gets its name from its path: the folder name directly after the last `workspaces` folder in the path, or `default` when the path has none. Its keys and its signed settings belong to that name.

- **The name stays the same.** `~/project` becomes `~/project-2`, or `~/a/workspaces/alpha` becomes `~/b/workspaces/alpha`. AMC keeps working. This machine remembers where the evidence was, so `amc verify` says that it is anchored at another path. If the folder lives at the new path now, run `amc session accept-head --reason "<why>"` yourself in a terminal.
- **The name changes.** `workspaces/alpha` becomes `workspaces/beta`, or a project folder moves under a folder called `workspaces`. No key works at the new path. AMC says "This folder was moved or renamed" and gives the old name. It does not call a record or a setting changed because of the move. `amc verify --repair` moves nothing in such a folder. Put the folder back at a path that gives it the old name. No command gives a workspace a new name.

A link can also give one folder two names, for example a link at `workspaces/alpha` that leads to `~/data`. Studio and `amc backup create --workspace` take the name the keys were made for. Every other command uses the real path, so a workspace that was made through such a link reads as moved in a terminal. Make a workspace at its real path.

AMC says this only when the folder's own key list verifies with the folder's own keys and names the other place. The verify commands still fail there.

In such a folder AMC still compares each signed setting with the fingerprint in its `.sig` file, and it names every setting that is different. That needs no key. It cannot check who signed the settings, and it does not check target profiles, because they carry a signature and no fingerprint. A person who changes a setting and writes the new fingerprint into the `.sig` file is found only when the folder is back.

## The limit, in one paragraph

When rows are removed below the newest checkpoint's head, every verify command fails on every machine and no further checkpoint is signed. When rows are removed and the checkpoint and anchor files that name them are deleted as well, the workspace reads as an older, consistent state; verify alone does not detect that, and only a record outside the workspace does (this machine's head record, or a public log entry that someone compares).
