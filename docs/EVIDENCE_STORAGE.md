# Evidence storage

How AMC stores evidence at rest, which keys protect it, and what is not claimed. Design and trade-offs: [ADR 018](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/adr/018-encrypted-ledger-worm-postgres.md) (proposed; Sid approval pending).

## Modes

| Mode | Where | Default |
| --- | --- | --- |
| SQLite ledger | `.amc/evidence.sqlite`, one writer, WAL | Yes |
| Encrypted inline payloads | Same file; `payload_inline` and `canonical_payload_inline` hold `amcenc:v1:` ciphertext | Off |
| Encrypted blobs | `.amc/blobs/`, AES-256-GCM | On (`blobEncryptionEnabled`) |
| Postgres session store | Session rows in a Postgres database; blobs and keys stay on the volume | Off (`amc evidence-stores migrate --to postgres`) |

## Ledger encryption

Turn it on in the signed ops policy, then create the data key and encrypt existing rows:

```yaml
opsPolicy:
  encryption:
    ledgerEncryptionEnabled: true   # optional key; absent means off
```

```bash
amc ops sign                     # re-sign the edited policy, as for any ops-policy change
amc evidence-stores encrypt      # creates data key version 1 if none, encrypts existing inline payloads, writes a signed receipt
amc evidence-stores encrypt --key-provider aws-kms --key-ref arn:aws:kms:...   # wrap the first data key under a KMS key
amc evidence-stores encrypt --rotate-key   # new data key version for new rows; old rows keep theirs
amc evidence-stores encrypt --rewrap [--key-provider P --key-ref R]   # re-wrap every version; no ciphertext changes
```

- **Keys.** Each data key is 256 bits and is stored only wrapped by a P2-08 KeyProvider key ([KEY_PROVIDERS.md](KEY_PROVIDERS.md)), in `.amc/keys/ledger-dek.json`, signed with the config-signature key. A changed or unsigned key file is refused. The default wrapping key is a vault-held AES key named `ledger-dek` (file provider, development only).
- **Anti-rollback.** The key file carries a `sequence` that rises on every rotation and rewrap. The highest sequence seen is kept in `<AMC home>/state/high-water.json` (P1-08's store, outside the workspace), so an older validly signed key file is refused (`ROLLBACK_DETECTED`). Independently, the ledger refuses to encrypt under a key version older than the newest version already in its ciphertexts, which covers a machine without the mark.
- **What is encrypted.** The inline payload of each evidence row, with AAD binding table, row id, column and key version: a ciphertext copied to another row or column does not open. Blobs were already encrypted. `meta_json` is not encrypted: it carries ids, tiers, receipts and hashes that queries read, and some writers put free text in it.
- **Verification without keys.** Rows written with encryption on hash their ciphertext, so the hash chain and every signature verify with no key, and an altered ciphertext fails verification. Checking payload bytes against `payload_sha256` needs the key or a plaintext export. A verifier whose key is out of reach (provider unreachable, vault locked) lists those rows in `payloadsNotEvaluated`: they are not errors and are not verified. A missing or rolled-back key file, a key version the file does not hold, a ciphertext that does not open, or a `payload_inline` that does not match `canonical_payload_inline` is a verification error.
- **Rows encrypted by the migration.** Their hashes covered plaintext. Verification decrypts them where the key is available; without it they fail verification with the reason "a row encrypted after hashing needs the ledger key or a plaintext export to verify". The migration receipt (`.amc/ledger-encryption/migration-<ts>.json`) records row counts, key version and the chain head before and after, which match.
- **Key provider unavailable.** An append that needs the data key and cannot get it is denied with the provider's error code, and no row is written. Verification still runs.
- **Reading payloads.** `readEventPayload` (`src/session/eventPayload.ts`) decrypts. Code that reads `payload_inline` with its own SQL sees ciphertext when encryption is on. Known readers to move onto `readEventPayload` before enabling encryption where they matter: `src/wire/workAcceptance.ts`, `src/agent/foreignSubagentRunner.ts`, `src/studio/nativeTaskValidation.ts`, `src/diagnostic/runner.ts`, `src/cli-trace-commands.ts`, `src/catalog/evidence/mappingAdapter.ts`, `src/budgets/nativeBudgetUsage.ts`, `src/actions/actionJournal.ts`, `src/session/surfaceCompaction.ts`, `src/session/spill/spillEvidence.ts`, `src/score/productionReadiness.ts`, `src/drift/continuousMonitor.ts`, `src/diagnostic/gates.ts`, `src/dashboard/build.ts`, `src/compliance/evidenceBinding.ts`, `src/audit/binderCollector.ts`, `src/assurance/executed/evidence.ts`, `src/acp/acpCommittedUpdates.ts`, and `src/a4` (P2-36).
- **Zeroization.** Plaintext keys live in process memory and are zeroized on exit or `closeLedgerDataKeys()`. In Node this is best effort. Keys and wrapped keys are never logged.

## WORM export

Signed retention segments (`amc retention run`) can be exported to an object store under a compliance-mode retention lock: "WORM export designed for SEC 17a-4-style retention". AMC makes no claim that an export meets any rule; the record-keeping duties need the D-08 experts.

```bash
npm install @aws-sdk/client-s3          # optional peer, loaded only for S3 targets
amc evidence-stores worm-export --bucket <object-lock-bucket> --retain-days 2190 [--prefix ws1/] [--region eu-west-1]
amc evidence-stores worm-verify --index <downloaded index object> --objects <download dir> --trust-list <signed trust list>
```

- Every segment, its manifest and its signature are uploaded as content-addressed objects (`objects/<sha256>`) with `ObjectLockMode: COMPLIANCE`, a retain-until date, a SHA-256 checksum and `If-None-Match: *`. Then a signed `worm-export-index.json` names each object's key, sha256, retain-until and version id.
- A bucket without Object Lock is refused before any upload. Every object is HEAD-checked after upload; anything not in compliance mode, or retained for less than requested, is refused.
- An object already at our key is accepted only if HEAD (with `ChecksumMode: ENABLED`) shows compliance mode, a retain-until at least as late as requested, a SHA-256 checksum equal to ours and, where one was recorded, the same version id. Anything else (for example an object planted under our key) refuses the export; it is never overwritten.
- Nothing is deleted and no retention is shortened. Re-running the export uploads only objects the bucket does not already hold.
- Offline verification needs the downloaded objects and a signed trust list that pins the workspace's artifact-seal key: a key carried in the export never vouches for itself. It checks every object's sha256, every manifest signature, and the event-hash chain inside and across segments (keyless, as for encrypted rows).
- Each export also uploads one ledger side-table segment (P2-36): every `a4_*` and `action_*` row, column-exact, read in one snapshot with the ledger head it was taken at, plus a manifest naming each table's row count and sha256. Retention segments carry ledger rows only, so this is what lets a restore from WORM hold A4 project state and the action journal, not just their audit rows. The signed index names both objects (`sideTables`), so its signature covers them; offline verification checks the snapshot against its manifest table by table. The objects are retained as long as the ledger's newest row would be, and never shorter than any segment. An index without a side-table segment (an export made before P2-36) still verifies its segments, but verification reports that it does not cover A4 or the action journal. Each export stores a full snapshot; unchanged rows re-export as the same objects.
- Compliance-mode locks cannot be shortened or removed, even by the account owner. Test with a dedicated bucket and a short retention.
- S3 Object Lock ships first. Azure immutable blobs and GCS bucket lock fit the same `WormTarget` interface and are not implemented. MinIO, a possible local object-lock target for CI, is AGPL-3.0, so CI uses the `filesystem-test` target until that licence is accepted.

## Guard events

Guard events still default to DUAL_WRITE: every event goes to `.amc/guard_events.sqlite` (authoritative for reads) and to `amc_guard_events` in `evidence.sqlite`. Retention with `retention.pruneGuardEventsAfterDays` now prunes both copies through P2-01's hold-aware deletion gate, so they stay in parity.

```bash
amc evidence-stores parity      # must report identical
amc evidence-stores backfill    # copies rows written before dual-write, if parity reports them missing
amc evidence-stores cutover     # refused unless parity is identical; records .amc/guard-events-stage.json
```

After cutover the workspace reads and writes guard events in `evidence.sqlite` only. The legacy file is left untouched, so reverting is a setting change: delete `.amc/guard-events-stage.json` or set `AMC_GUARD_EVENTS_STAGE=DUAL_WRITE` (the variable overrides the record in both directions). A new workspace is cut over the same way; parity of two empty stores is identical.

## Postgres session store

An optional backend for the session spine (ADR 018, decision 5). It keeps the session-store contract synchronous by running the `pg` driver in a worker thread and blocking on `Atomics.wait` until each call returns.

```bash
npm install pg                                   # optional peer; without it the store refuses with POSTGRES_DRIVER_MISSING
printf '%s\n' 'postgres://amc@db.internal/amc?sslmode=verify-full&sslrootcert=/etc/amc/pg-ca.pem' > /etc/amc/pg-url
chmod 600 /etc/amc/pg-url
export AMC_POSTGRES_URL_FILE=/etc/amc/pg-url     # the variable names the file; the URL is never read from env or argv
amc evidence-stores migrate --to postgres        # copy, check parity, write a signed receipt, pin the backend
```

- **Connection requirements.** The URL comes only from the file named by `AMC_POSTGRES_URL_FILE`, which must not be readable by group or others. It must set `sslmode=verify-full`. The server must authenticate with SCRAM over TLS: a server that asks for MD5 or a cleartext password has the socket closed before the password is sent, and a connection without a SCRAM exchange (for example `trust`) is refused.
- **One writer per chain.** Every append locks the chain head (`SELECT … FOR UPDATE` on `amc_chain_heads`) in one transaction. `UNIQUE (chain_id, prev_event_hash)` makes a fork unwritable even without the lock, and the head update only applies to the head that was read. Several AMC processes may write the same workspace; they queue.
- **Idempotent retries.** Pass a stable `id` and the same event fields on each attempt. Before the first append, AMC signs the empty starting position. If a commit reply is lost, even a restarted writer can check the chain, authenticate the recorded event and return it once. A retry can advance the signed position only to that matching event. Replaying an older ID cannot move the position backwards. A different event under a used ID is refused.
- **After an uncertain commit.** Retry the original ID before relying on its outcome. A commit that has no acknowledgement and no signed position covering it may still be lost if the database rolls back before that retry. Use an independent record for evidence of completeness. Migration preserves the original SQLite row numbers. Above the signed position AMC requires consecutive PostgreSQL positions.
- **Primary loss.** Every call fails closed with `POSTGRES_UNAVAILABLE`: a lost connection, a demoted primary (SQLSTATE 25006), or no reply within 10 s. The message says what is known about the failed call. A call refused before it reached the server (no connection, a demoted primary) wrote nothing. When the connection was lost or no reply came after the statement was sent, its outcome is unknown, because a commit may have landed before the reply was lost; an append retried with the same event id returns the committed row instead of writing a second one. If the worker thread that holds the connection dies from an uncaught error or `process.exit()`, the client notices at once, even inside a transaction that never yields: a call in flight fails with an unknown outcome, and after a death between calls the next call fails once without being sent, with a note that any open transaction was aborted; retry from the start of the transaction. A worker that ends without running its handlers (out of memory) raises no flag: a call waiting on it, or a next call made before the event loop delivers the worker's `error` event, waits out the 10 s timeout and reports an unknown outcome; a caller that yields to the event loop between calls gets the immediate "not sent" failure instead. The next call reconnects, so appends resume once the HA platform has promoted a new primary. Measure the stall a failover causes against the 50 ms p95 local-authorization budget with `scripts/postgres-failover-harness.mjs`.
- **Writer open authenticates history.** A writer verifies the stored chain, signatures and session seals before it appends, as the JSONL writer does. `amc verify` on a Postgres workspace reads the store and reports it as an error when it cannot (no driver, unreachable, no chain id); it never passes evidence it did not see.
- **Signed head in the workspace.** Whoever controls the database can delete the tail and rewind `amc_chain_heads`. So after each append it commits (and after a migration) AMC signs the chain head with the monitor key into `.amc/postgres-store-head.json`. Verification and writer open require the last row to match `amc_chain_heads` and the chain to still hold the signed head at its sequence; a missing signed head while rows exist is an error. The signed head is a floor: rows appended after it by another process are allowed.
- **Readers.** Run verification, budget projections, native session reads and audit packets read a Postgres workspace's rows from Postgres, as they read JSONL. `amc verify --repair` refuses a Postgres workspace by name, and the A4 Adapt probe refuses one (`SESSION_STORE_POSTGRES`), as it refuses JSONL.
- **Shared databases.** Each workspace writes its own `chain_id` (recorded in `.amc/postgres-store.json`), so one database can hold several workspaces. Event ids are keyed per chain, and an append whose id another chain already holds is refused rather than treated as a retry.
- **Migration.** `amc evidence-stores migrate --to postgres` authenticates the SQLite history and runs the backend determinism check (which writes three rows to a scratch chain under a fresh id) first. It then copies every mirrored table (`evidence_events`, `sessions`, `runs`) in one Postgres transaction and, inside that transaction, compares every copied table with SQLite row by row and column by column and checks both head rows. Any refusal rolls the transaction back, and nothing in `.amc` has been written by then (P2-09d-M1). Only after COMMIT does it sign the chain heads, write `.amc/postgres-store/migration-<ts>.json` signed with the config-signature key, record the chain id in `.amc/postgres-store.json` and pin the workspace to Postgres. If one of those local writes fails, run the command again. If the chain id was not yet recorded, the retry copies under a fresh id, and the committed rows stay behind under an id the workspace does not name. If it was recorded, the retry checks that the chain holds exactly this workspace's copy and finishes. A chain that holds any other rows is refused, never merged. Producers that write through the SQLite ledger directly keep writing `evidence.sqlite`.
- **Mirrored tables are a list.** `POSTGRES_MIRROR_TABLES` (`src/persistence/postgres/postgresSchema.ts`) declares each table's DDL, columns and SQLite reader. Since P2-36 it also declares A4's `a4_*` tables and the action journal's `action_*` tables (`postgresLedgerSideTables.ts`), and migration copies them in the same transaction, compares them with SQLite row by row and column by column, logs one mirror entry per A4 project and action execution, and checks every scope against the log, held to the head it is about to sign, before it commits.
- **A4 and the action journal (P2-36): write-through, fail closed.** SQLite stays the store A4 and the journal verify and read. On a Postgres workspace each of their write transactions, as its last step and still inside the SQLite transaction, copies the rows of the one project or execution it touched into Postgres and appends an entry to `amc_ledger_mirror_log`, in one Postgres transaction, and commits it. SQLite commits only after Postgres has, so a Postgres write that cannot commit rolls the A4 or journal transition back (503 `LEDGER_MIRROR_UNAVAILABLE`); no transition exists that Postgres lacks. A commit whose reply was lost counts as committed only if the entry it wrote reads back. This was chosen over mirroring after the SQLite commit because a mirror that trails can lose a committed transition on failover; the cost is that each A4 or journal write holds the SQLite write lock for a few Postgres round trips, and that both are refused while Postgres is unreachable.
- **A4 parity is verifiable.** Each mirror-log entry names a scope (`a4:<projectId>` or `action:<executionId>`) and the sha256 of its rows; the log is hash-chained, and after each commit AMC signs its head with the monitor key into `.amc/postgres-ledger-mirror-head.json`, as for the session chain. Before every write, and in `amc a4 verify`, `amc verify` and A4 readiness, the scope's Postgres rows must hash to the last logged digest (rows changed outside AMC), that digest must equal the SQLite rows' (divergence), no Postgres row may exist that SQLite lacks, and the log must still hold the signed head (truncation or rewind). Verification also re-hashes the whole log. Divergence refuses the write and the project read with `LEDGER_MIRROR_DIVERGED`; the mirror never deletes or repairs rows. An unreachable mirror fails verification but not reads: the rows read verify on their own signed chain. A project or execution Postgres has never held (written before the workspace was pinned, by a process that did not migrate) is `LEDGER_MIRROR_BEHIND`: verification fails, reads do not, and its next write copies it whole. Stores and journals check the pin on every write, so one opened before `migrate --to postgres` starts mirroring at once. Liveness columns (`heartbeat_ts`) and `a4_requests` (idempotency bookkeeping, pruned across projects) are copied but not compared; Postgres keeps pruned request rows. The audit rows the side rows name stay in `evidence.sqlite` with every other direct ledger producer's rows; WORM segments carry them.
- **Grants.** Give the AMC role `SELECT, INSERT` on `evidence_events` and `amc_ledger_mirror_log`, `SELECT, INSERT, UPDATE` on `sessions`, `amc_chain_heads` and the `a4_*` and `action_*` tables (the mirror upserts head and index rows), and nothing else, so the database role cannot delete evidence even with AMC's credentials.
- **HA platform.** CloudNativePG, Patroni or a managed service; the operator chooses. Use synchronous replication if a committed append must survive the primary's loss: AMC cannot observe the server's durability settings, so the store declares `powerLossDurable: false`.
- **Not verified here.** The tests run the store against a SQLite-backed fake driver through the real worker bridge. Conformance, determinism and failover against a real Postgres are the runbook `docs/runbooks/POSTGRES_FAILOVER.md`, pending.

## Backups

Backups capture each SQLite file with `VACUUM INTO`, a consistent snapshot taken from a read transaction, so appends during a backup cannot tear it. WAL and shared-memory sidecars are not copied. An encrypted ledger is backed up as ciphertext with only its wrapped keys, so restoring it needs the KeyProvider. See [BACKUPS.md](BACKUPS.md).

### Retaining a hosted workspace

A host administrator can archive a workspace with `POST /host/api/workspaces/delete` and the workspace ID. For the equivalent local command, stop the host and its workers first. One host process owns the host directory while running. Open hosted workspaces through that host. Standalone Studio refuses to start inside its managed workspace directory, including an archived copy or a path that points there. Stop independent jobs that write to those files before using either archive command. The local archive, resume and purge commands refuse to run while that process owns it. Stop older host versions before upgrading. Confirm the workspace ID and keep a separate verified backup before changing retention.

```sh
amc host workspace delete --dir /srv/amc --id example
```

AMC checks for applicable legal holds before stopping the selected workspace and again before moving it. If a writer has yet to finish when shutdown times out, AMC refuses the move. AMC keeps new writes to that workspace on hold until the host restarts. Allow the writer to finish, inspect the recorded outcome and restart the host before retrying. A hold or an unreadable registry blocks the move. AMC then records the planned move, suspends the workspace and moves its folder to a unique location under `workspaces/_deleted/` on the same filesystem. It checks the folder and its `.amc` directory before marking the workspace deleted. Inspect the printed path or the HTTP response's `tombstone` field. The same disk, keys and access controls still need protection. This operation leaves external copies and any Postgres data in place.

If a request fails or times out, stop all host writers before investigating. Inspect the workspace status and the latest archive events in a read-only view of the host database. Replace `example` with your workspace ID in both queries.

```sql
SELECT workspace_id, status FROM workspaces WHERE workspace_id = 'example';
SELECT ts, event_type, actor_username, json_extract(meta_json, '$.tombstone') AS retained_folder
FROM host_audit WHERE json_extract(meta_json, '$.workspaceId') = 'example'
AND event_type IN ('WORKSPACE_ARCHIVE_STARTED', 'WORKSPACE_DELETED', 'WORKSPACE_PURGED')
ORDER BY rowid DESC LIMIT 3;
```

- **Active** means no archive has been committed. Check the original directory, permissions and filesystem before trying again.
- **Suspended** can indicate an interrupted archive. Check the original and the recorded destination against your independent records. Once you have resolved the cause, use `amc host workspace delete --dir /srv/amc --id example --resume` offline to finish. Exactly one of the two folders must exist. Its device and inode numbers and those of its `.amc` directory must match the recorded originals. If the checks fail, preserve both locations and use your verified backup and recovery procedure.
- **Deleted** means the host record is closed. Check for a later purge event. Verify the contents and any evidence signatures separately. The host database can be changed by a local administrator. See [host database limitations](SECURITY.md).

Purge permanently removes the recorded directory. Check retention requirements, legal holds and backup recovery first. The command requires the exact archived directory, the completed host audit entry and a verified hold register at that location with no applicable holds. It refuses active or suspended workspaces, missing registers and older archives without recorded folder identities. A register bound to the original absolute path can remain unverifiable after a move. In that case, keep the archive and the original checkpoints. Do not reset the register to make a purge succeed.

The host database records the start and completion of the purge separately. If removal stops partway through, preserve the remaining files and inspect the host audit and separate backup before attempting any recovery.

## Schema versions

An AMC refuses a ledger migrated by a newer AMC: "ledger schema version N is newer than this AMC; restore the pre-upgrade backup or upgrade AMC". Migration 14 (P2-09) lets `canonical_payload_inline` change once, from plaintext to its `amcenc:v1:` ciphertext; every other write-once column stays protected.

## What is not claimed

- Field encryption hides inline payload content from someone who reads the database file. It does not hide `meta_json`, row counts, timing or sizes.
- Postgres HA protects session rows and speeds failover. Blobs, keys, Studio, `host.db` and the other SQLite files stay on the volume, so the chart keeps one replica.
- Key protection is whatever the KeyProvider describes ([KEY_PROVIDERS.md](KEY_PROVIDERS.md)); the file provider is a development option.
