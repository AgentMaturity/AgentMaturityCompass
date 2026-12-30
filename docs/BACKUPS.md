# Backups

AMC supports signed, encrypted, offline-verifiable workspace backups.

A copy can hold up to 1,000,000 files and folders and about 2 GB, packed or unpacked.

## Commands
- `amc backup preview [--workspace <source>]`
- `amc backup create [--workspace <source>] [--out <file.amcbackup>]`
- `amc backup list`, `amc backup try <name>` and `amc backup open <name> [--to <folder>]` for the copies of this workspace
- `amc backup verify <file.amcbackup> [--pubkey <path>] [--checkpoint-workspace <original-path>]`
- `amc backup print <file.amcbackup>`
- `amc backup restore <file.amcbackup> --workspace <operator-workspace> --to <dir> --pubkey <recorded-auditor.pub> [--force]`

## Security Model
- Backup manifest is always signed (Ed25519 auditor key).
- Backup payload is encrypted with passphrase AES-256-GCM when ops policy requires encryption (default).
- Verification works offline without disk scratch; print reads the manifest without extracting it to disk:
  - verifies manifest signature
  - verifies encrypted payload hash
  - verifies decrypted file hashes
- For encrypted copies, AMC first reads the file named by `AMC_BACKUP_PASSPHRASE_FILE`. If no path is set, it reads `AMC_BACKUP_PASSPHRASE`. It trims surrounding whitespace. When neither is set, AMC asks a person at a terminal. A script is never asked and gets an error. Use the same password to make, check and restore the copy.

## Before you update

Stop work in the older folder. With the new AMC, you can inspect it before deciding whether to update. Try `amc rules show`, `amc history` or `amc trace list`. If a command needs newer records, AMC stops and tells you how to make a copy.

When `amc up` asks about the update, press **Enter** for **Back**. Run `amc backup preview` to see which files AMC will copy. Then run the exact command AMC showed in that folder. The new AMC makes the copy without updating the folder. Unattended starts print the warning and continue, so make the copy before starting them.

This example saves the copy beside the older folder. Use the file name from the notice if it differs. The third line saves the public key of the folder. The last line checks the copy with it. Keep the key file as well: it shows later who signed the copy.

```sh
amc backup preview
amc backup create --out ../before-update.amcbackup
cp .amc/keys/auditor_ed25519.pub ../auditor.pub
amc backup verify ../before-update.amcbackup --pubkey ../auditor.pub --checkpoint-workspace "$PWD"
```

Keep the passphrase for the folder's keys and the password for the copy. A script can name separate private files in `AMC_VAULT_PASSPHRASE_FILE` and `AMC_BACKUP_PASSPHRASE_FILE`. Keep both files outside the workspace.

The copy keeps every record in its earlier format. AMC adds no entry to the older folder. The signed copy itself is the record. If copying fails, the folder stays unchanged. Check the message and try again with a new file outside the folder.

Check the copy before choosing **Go on**. Use a separate, current workspace to run `amc backup restore` or `amc backup open`. Both keep the earlier records in their original format. For a restore, save the number that `shasum -a 256 .amc/keys/monitor_ed25519.pub` shows in the older folder, and set `AMC_EXPECTED_MONITOR_FINGERPRINT` to it. The restore of those records then gives you an **offline copy** and exits 2. Without the number it exits 1. Keep the copy offline. Use `open` for reading the files. The new AMC still asks before updating those records in a terminal. See [Scheduled recovery copies](#scheduled-recovery-copies) for the checks on the original path and the saved checkpoints.

## Make a copy on the settings page

Sign in as an owner on the computer where AMC runs. Open **Settings** (`/console/settings`), choose **Records and copies** and press **Make a copy**. Type a password twice, at least 10 letters or numbers. AMC locks the copy with it, keeps it nowhere and writes it into no record.

A copy holds what AMC keeps in the folder `.amc` of this workspace: records, chats, rules, tool programs that are saved for this folder, and the locked keys. The files of your project are not in it. What you saved for all your folders lies in the AMC home folder and is not in it either: keys of AI companies, skills, and tool programs that are only for you.

The copy goes into the folder `AMC copies` in your home folder, always under a new name with the day and the time. A page cannot choose another place. To keep copies on another disk, make that folder a link to it yourself. AMC opens the copy and compares every file with its signed list before giving it its final name. This also applies to `amc backup create --out`. You can keep using the page while AMC works. The copy includes the records at the time AMC took the snapshot. Later messages stay in the working folder.

An operator sees when AMC last made a copy, and that it is older than the days in **When a copy is too old**. AMC makes no copy while it is locked, while it only reads, or while an AI agent runs the command. `GET` and `POST /api/v1/keeping/copies` answer the page.

A copy is whole only when the records check out and no file named in them is missing or damaged. AMC checks this while it makes the copy. If something is wrong, AMC still copies what is there. A damaged file goes into the copy as it is. The copy leaves out a saved text that AMC may not read. AMC counts missing, damaged and unreadable files separately from files the signed copy rules leave out.

Run `amc verify` in the original folder to see which records are affected. For a file that AMC may not read, or for the signed list of saved texts, run `amc blobs verify`. Checking the signed copy confirms the files it contains. Restoring it cannot bring back an absent file or repair a damaged one.

The page lists the newest five copies in that folder. **Try it** opens one with its password and compares every file in it with the signed list. It leaves the copy alone and reports a wrong password or a damaged copy. It also repeats what AMC found in the records when it made the copy. You can keep using the page meanwhile. When rules or holds are newer than the copy, the page adds that AMC gives its files back for reading only.

**Get it back** shows the command `amc backup open <name>`. Run it or `amc backup try <name>` from a folder set up by this AMC. AMC records the check there. An empty folder or one from an earlier AMC cannot do that. On another computer, run `amc init` in a separate empty folder first.

`amc backup list` names the copies of this workspace. You can also give the path to a copy. When another workspace signed it, both commands show its signing key and ask whether the copy is yours. Compare the key with the one you saved, or name the key file for `open` with `--pubkey`. Enter the copy's password. **Open** puts the files in a new folder beside the copy, or where you specify with `--to`. It never writes over anything. Keep those files for reading. Do not start AMC there.

**Open** checks the records in the new folder. If some do not fit together, it names the file that lists them and exits 1. The words of the chats stay locked, so AMC cannot check them there. It says whether it checked them when it made the copy.

The words of chats in a copy are locked twice, with the password of the copy and with the passphrase of the workspace. Keep both. `amc vault passphrase` sets a passphrase that you know when AMC made one for you. To put a whole workspace back into its place, see [Put a folder back into its place](#put-a-folder-back-into-its-place).

A copy keeps the words that were there when it was made. When you delete the words of a chat later, or end a private chat, older copies still hold them. Delete those copies yourself.

## Copies that AMC makes by itself

Press **Set it up** beside **Copies by themselves**. Choose every day or every week, how many of these copies to keep, and a password. AMC keeps the plan and its password in the key store of this workspace, and the page never shows the password again. Keep it yourself as well: when the computer is gone, only you have it.

AMC looks every ten minutes while it runs. When a copy is due, it makes one with a name that ends in `-plan.amcbackup` and reads it back. It then keeps the number of recent planned copies you chose. If records are missing or damaged, AMC compares the earlier planned copies and also keeps the most complete one. For example, with a limit of three, a fourth copy can stay if it holds more of your history. If none of them is whole, copies that carry no result of a check stay as well. If AMC may not read one of them just then, it deletes nothing. Once a new copy is whole, the usual limit applies again.

AMC deletes no copy that you made. To keep a copy of the plan for good, give it another name. While something is held under **Do not delete**, the older copies stay too. When a try fails, the page says why, and AMC tries again an hour later. It makes no copy while it is locked, while it only reads, or while an AI agent has the workspace. A copy that AMC cannot read back stays off the list.

## How long records stay

With **Pro**, the same group has three numbers: **Keep the words** (words of chats and calls), **Move records into the archive**, and **Keep the notes of checks**. A shorter time makes AMC less strict, so AMC asks a second time. **Who asks for more days** names the law or the organisation behind the smallest number that counts here, and AMC refuses a smaller one. The rules of laws in AMC are drafts that an expert has not reviewed yet.

AMC removes nothing by itself. **Show what would go** counts first. **Tidy up now** then removes the words of older records for good, and moves older records into the archive. The signed line that says what happened, when and by whom stays. Words that must not be deleted stay as well, and AMC never deletes an archive file. In a terminal: `amc settings list records`, `amc retention run --dry-run` and `amc retention run`.

## Do not delete

While a case is open, records must stay. With **Pro**, press **Keep something**, choose everything here or one of your own chats, and write why. AMC signs the reason, your name and the day into its list of legal holds. From then on every way to delete those records is refused, for everybody and also in a terminal: deleting a chat, tidying up, and removing data for a person who asks for it. When AMC cannot read the list, it deletes nothing.

Ending it takes the password of an owner. Whoever placed it cannot end it as long as the workspace has another owner. The records say who placed and who ended it, without the reason. A person who can open the key store of this workspace can still end a hold with `amc legal-hold --release` in a terminal.

New copies work while something is held, because a copy deletes nothing. Replacing an older copy and restoring one are refused until the hold ends. In a folder that belongs to no tenant, `amc legal-hold --issue` takes `--tenant this-workspace`. A hold with any other tenant blocks every deletion there, whatever it names.

## Locks, a power cut, and where the records are

With **Pro**, three more lines say how the records lie on the disk.

- **Locks on the words**: whether the words of chats and calls are locked, and from which day the key is. **Make a new key** locks new words with a new key. Older words stay as they are, and AMC keeps the older keys to read them. AMC's own short notes are locked only after you turn that on, as [EVIDENCE_STORAGE.md](EVIDENCE_STORAGE.md) describes. In a terminal: `amc blobs key rotate`.
- **After a power cut**: whether AMC waits until the disk has written a record. On a Mac it does. Elsewhere set `security.durability: power-loss` in `.amc/amc.config.yaml`.
- **Where the records are**: in this workspace, or in a shared database. A copy of the workspace does not hold the list of records of a shared database, and says so. When you sent archive files to storage outside with `amc evidence-stores worm-export`, the line names the day.

## In a terminal

`amc backup create` asks for a password twice, puts the copy into the folder `AMC copies` under a new name and reads it back. A chat can continue while AMC copies a long history. If other work keeps changing the files, wait a minute and try again. For a copy over the limit, check `amc backup preview` with the owner before changing what the copy includes.

With `--out` you choose where to save the checked copy. For an older folder, choose a new file outside that folder. Use `amc backup verify` to check it against a trusted signing key. This check also refuses a copy that predates the current rules.

Keep the password file private and outside the workspace. Store the copy separately. To check who signed it, pass `--pubkey` with the auditor key you recorded independently.

## Put a folder back into its place

A copy brings back what AMC keeps in a folder: chats, records, rules and keys. It does not hold the files of your project.

Save these things outside the folder before you need them:

- The copy and its password.
- A passphrase for the keys of the folder that you know. AMC may have made one for you. `amc vault passphrase` sets your own. Make a new copy after that. On the same computer AMC does not put a copy with earlier keys back into its place.
- The file `.amc/keys/auditor_ed25519.pub`. It shows who signed the copy.
- The number that `shasum -a 256 .amc/keys/monitor_ed25519.pub` shows. It shows who wrote the records.
- For another computer: the folder `~/.amc/control-checkpoints` with everything in it, also the hidden files. AMC compares the rules in the copy with it. Save it again after each change of your rules.

To put the folder back:

1. Stop AMC. When the old folder is still there, give it another name. Keep it until everything works.
2. Go to another folder where you use AMC. AMC writes down there that you put a copy back. If you have none, run `amc init` in an empty folder.
3. Type the command there. `--to` names the place where the folder was.

   ```sh
   amc backup restore ../my-folder.amcbackup --workspace . --to ../my-folder --pubkey ../auditor.pub
   ```

4. AMC asks for three things, and shows none of them: the passphrase of the folder you are in, the password of the copy, and the passphrase that the copied folder had when you made the copy. A passphrase that does not open the copied folder changes nothing.
5. On the same computer AMC has seen newer records than the copy holds. The files are back, but the command exits 1, and AMC sends nothing to an AI from there. Go to the folder and say that you brought back the older copy yourself: `amc session accept-head --reason "I brought back an older copy"`.
6. Copy the files of your project from the folder with the other name. `amc sessions list` shows your chats.

On another computer, first put `control-checkpoints` into the folder `.amc` of your home folder there. The folder needs the same path as before. Set `AMC_EXPECTED_MONITOR_FINGERPRINT` to the number that you saved, or compare that number later with `amc trust pin-monitor` in the restored folder. Until you did one of the two, the command exits 1.

A script is never asked. `AMC_VAULT_PASSPHRASE_FILE` names one passphrase, so the folder in `--workspace` needs the same one as the copied folder. When it does not fit, AMC changes nothing and says so.

## Scheduled recovery copies

For offline inspection on an isolated machine, add `--inspection-source <original-absolute-path>` to `backup restore` and name a different, new directory as the target. AMC checks the archived controls against their original checkpoints. It refuses an older revision against a newer checkpoint chain. A successful inspection copy carries a warning and exits 2. It is unsuitable for service. Normal restore requires the original control path and checkpoint store. Keep an independent copy of the checkpoint trust pins. The auditor key supplied by `--pubkey` authenticates the backup envelope only.

Signed control journals require the matching external checkpoints. Verification refuses a standalone bundle with such journals. Restore the dedicated checkpoint directory and its sibling `.shards` directory first, set `AMC_CONTROL_CHECKPOINT_DIR`, and verify with the original absolute workspace path. Restoration checks the target against the checkpoint signatures, pinned signer, revision and head hash before replacing anything. Use an isolated recovery machine with the same path. Never roll back a live checkpoint store to make an old backup pass.

After recovery, use the monitor fingerprint you saved separately to run `amc verify --expect-monitor <fingerprint> --require-head-anchor --json` in the recovered folder. A trusted restore on a fresh machine records the signed SQLite restore event at its final path. That record can detect later loss on this machine. It cannot tell you whether the original machine saw additional work after the backup. Compare a separately retained signed checkpoint or receipt before resuming operations.

AMC reads that position back. If the machine cannot retain it, the command reports that the files were extracted and exits 1 by default. Keep the folder offline. Save the report even if AMC could not write the warning file.

AMC allows 60 seconds for each archive step, with more time for larger copies and longer file lists. If a step times out, AMC tells you how many seconds it allowed. Try again when the computer is less busy.

If this machine still has a verified original elsewhere, the command labels the result **Verified offline copy** and exits 2. The copy gets no local position of its own. Keep it offline. An inspection also exits 2. Keep the source, both copies and the verification report. Have the owner investigate before accepting any change of history.

Before using `--force`, stop Studio and every program with this workspace open. [SQLite warns against moving an open database](https://www.sqlite.org/howtocorrupt.html#_unlinking_or_renaming_a_database_file_while_in_use). AMC checks for open writers, blocks new AMC ledger writers during replacement and compares the existing history even on a machine with no prior observations. Use a local disk. The AMC lock cannot stop another program that ignores it.

AMC also compares signed SQLite and JSONL session records, including sessions with no events. It checks that the unsigned practice ledger is offline. If a directory to be replaced contains another workspace, the restore stops. Choose a new folder and recover each workspace separately. Let setup finish before you restore a workspace. During a restore, AMC also stops new workspace setup and recovery inside that folder. Try again after the restore finishes.

In a recovered folder with the current record format, `BACKUP_RESTORED` describes the checks on the staged files. The operator workspace records the final result in `BACKUP_RESTORE_RESULT`. It links that result to the signed restore record when there is one. Save the printed event hash. If that last record fails or AMC reports leftover staging files, keep the folder offline. Protect the staging folder named in the warning. Save the report with both the recovered path and the location of the previous copy.

The local engineering targets for a team workspace are at most one hour of data loss and one hour to restore. Use a private encrypted off-host volume with immutable snapshots, separate credentials and a dedicated checkpoint store. Create the empty marker `.amc-backup-volume` on the mounted volume. Supply the paths named in `scripts/scheduled-backup.sh` in the source repository through the scheduler's protected environment. Keep the vault secret, backup password and original public-key pin separate from the volume.

An example crontab entry with a half-hour safety margin is `*/30 * * * * /opt/amc/scripts/scheduled-backup.sh`. The script uses the installed `amc` command, checks the copy with its archived checkpoints and publishes the directory only on success. Investigate nonzero exits and any `.pending.*` directories. Run a separate restore drill after setup. This repository does not install the schedule or choose a destination.

After building, run `pnpm exec vitest run tests/backupQualification.test.ts` with `AMC_DRILL_RECEIPT_DIR` set to an empty test output directory. The release gate retains signed fixture receipts in `tmp/release-gate/drills`. These measure the local SQLite fixture. They do not establish production recovery times or qualify a replication service.

## SQLite files
- Each SQLite database in the backup set (`evidence.sqlite` among them) is captured with `VACUUM INTO` from a read-only connection: one consistent snapshot, committed WAL content included, taken without stopping writers. Its `-wal`, `-shm` and `-journal` sidecars are not copied, and the manifest hashes the snapshot.
- An encrypted ledger ([EVIDENCE_STORAGE.md](EVIDENCE_STORAGE.md)) is backed up as ciphertext with only its wrapped data keys, so restoring it needs the same KeyProvider.

## Postgres session store

Close all local PostgreSQL session writers before replacing the folder. AMC checks for each writer until it closes. This check covers the local writer processes that use this folder. Stop remote writers and verify your database backup separately.

A workspace pinned to the Postgres session store (see [EVIDENCE_STORAGE.md](EVIDENCE_STORAGE.md)) keeps its session rows in Postgres, and `amc backup` does not copy them. Back them up with the database's own tooling (base backups with WAL archiving, or the managed service's point-in-time recovery). The workspace backup still carries what the rows need to verify and to be read: `.amc/postgres-store.json` (the chain id), the signing keys and the blobs.

## Format
`.amcbackup` contains:
- `manifest.json`
- `manifest.sig`
- `keys/auditor.pub`
- `payload/workspace.tar.gz.enc`
- `payload.sha256`

## Restore Behavior
- Restore verifies bundle before extraction.
- Every refusal is decided before anything is written: a bad signature or hash, an existing target without `--force`, and a target that holds another workspace. With `--force` the target must be the backup's own workspace (the same key set), and the backup's key set must pass this machine's anti-rollback marks for the target path; another tenant's workspace, or this one after a key rotation, is refused, so restore into a new directory instead.
- Use an initialized operator workspace outside the restore target and on the same filesystem. Restore stages there and records scratch deletion decisions in its ledger under evidence and blob holds. A gate or verification refusal does not publish the staged copy. Over an existing workspace, replaced entries (normally `.amc`) are kept in `<target>/.amc-pre-restore-*`; handle those entries under the workspace's retention and legal-hold rules.
- After restore, AMC runs ops/transparency verification checks.
- Before replacing a folder, AMC compares the records in the backup with the evidence history this machine remembers at the destination. If the ledger check fails, an existing destination stays intact, even with `--force`. Protected restores also refuse to publish a failed ledger to an empty path.
- A valid signature ties the archive to the signing key. The original workspace may have newer records, including audit entries written while creating the backup. On an ordinary restore to a missing folder, a failed ledger check leaves an untrusted copy with `.amc/RESTORE_WARNING.txt`. The command exits 1 by default. Keep the copy offline and preserve the original, the backup and the verification report for the owner. Never reset this machine's history to make a backup pass.
- A restore checks its copy under the workspace id of the restore target's real path. That id is the name of the folder after the last `workspaces` segment of the path when that name is a valid workspace id (2 to 63 lowercase letters, digits or hyphens, starting with a letter or digit), and the default id `default` otherwise.
- `amc backup verify` resolves the original folder passed to `--checkpoint-workspace`, including relative paths and links. It checks the workspace ID at the resolved path. If a key revocation list is present but its workspace ID cannot be read, recovery verification stops. Keep the original backup intact and try a verified copy. A matching ID alone cannot establish trust.

- A backup whose key records are bound to another workspace id than the target's real path names is refused. Nothing is written to the target, and the message names the id the key records carry, the target's real path and the folder ending to restore into.
- Restore the backup of a workspace created at a path that ends in `workspaces/<id>` into a path that ends in `workspaces/<id>`, for example `--to /tmp/amc-restore/workspaces/<id>`.
- Restore a backup whose key records carry the default id (a workspace created at a path that names no workspace id) into a path that is not under a folder named `workspaces`, or into one that ends in `workspaces/default`.
- A target typed through a link is judged by its real path, which the message prints.
- `amc backup create --workspace <dir>` accepts a link. When the link and the real path give the workspace two different names, the backup uses the one the workspace's keys were made for.

## Transparency
- For the current record format, AMC adds `BACKUP_CREATED` and `BACKUP_RESTORED` entries to the transparency log. [Before an update](#before-you-update), the signed copy itself is the record.
- Merkle root history updates alongside transparency appends.
