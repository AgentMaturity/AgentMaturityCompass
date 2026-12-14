---
"agent-maturity-compass": minor
---

The verify commands compare the evidence ledger with its own signed checkpoints, and say how far the end of the evidence is proven.

**Behaviour change.** `amc verify`, `amc verify all`, `amc evidence verify`, `amc session verify` and `amc agent-loop verify` now fail with exit code 1 for a ledger that no longer holds the head of its newest signed checkpoint, that holds another number of events up to that head, or that records a checkpoint whose file is gone. Checkpoint files that do not verify fail the same way with a fixed reason. Each message starts with "Signed ledger checkpoints:". Before, such a ledger passed on a machine that held no head record for the workspace. The public log anchor line no longer reads "verified" in that case: it reads `INVALID (the ledger no longer holds the head of anchored checkpoint N)`, and the `public-anchor` check fails. A workspace with no checkpoint is not affected.

- No further checkpoint is signed over a ledger that contradicts its newest checkpoint. The scheduler reports the refusal once and keeps writing evidence rows.
- `amc verify --repair --apply` with the archive action now moves `.amc/time/checkpoints/` and `.amc/transparency/anchors/` into the same quarantine folder as the ledger they describe, and the signed receipt lists them. The next checkpoint is sequence 1. `amc verify --repair` plans that archive for a ledger whose rows verify and whose checkpoint it contradicts; restore the missing rows from a backup instead when one holds them. A workspace that an earlier version repaired still holds the old checkpoint files and fails verify until `amc verify --repair --apply` is run.
- On a machine that holds no head record for the workspace, a workspace with a signed checkpoint gains one sentence that starts with "Evidence end:". Where the head record is checked, the output is as before. With a verified public log anchor it names the checkpoint, the log and where the checkpoint's head stands among the events held now, and says "end unproven" for the events after it. Without one it says the checkpoint is signed with the workspace's own key and kept in the workspace, so it is not an outside record. `verify all` and `evidence verify` carry it in `checkpointNotes` of their JSON output.
- A host-mode workspace verified from a copy whose folder path no longer names its workspace id fails with "the checkpoint files name another workspace id".
- Bundle and certificate verification are unchanged: an exported copy carries no checkpoint files.
- `amc verify all` adds a note when the workspace holds a repair archive of an earlier evidence store, naming the newest one.
- New page `docs/security/verify-limits.md` lists what verify shows and the cases it does not detect.
