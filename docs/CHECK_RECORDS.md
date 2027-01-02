# Check your records

AMC writes a signed record of the steps that reach it. This page shows how you, or somebody who does not trust you, can check it.

```sh
amc trust pin-monitor     # once: say yes to the key that signs the records here
amc session check         # check your newest chat
amc verify                # check the whole folder
```

Type them in the folder whose records you want to check. `amc session check` says **Checked**, **Half checked** or that the record does not check out, and what to do next. For another chat, take its number from `amc sessions list`. For one chat that somebody sent you as a file, use `amc session verify-export` ([Save a chat](CHATS.md#save-a-chat)). To check without AMC, use the [standalone verifier](STANDALONE_VERIFIER.md).

AMC signs every record of a folder with one key. `amc trust pin-monitor` shows its fingerprint, a long number, and asks you to type `yes`. After your yes, AMC accepts only records that are signed with this key. It then notices when somebody puts other records in the folder. In a new folder in which only you worked, confirm the key at once and keep a copy of the number somewhere else. When you have a copy already, compare the two numbers. When they differ, somebody changed the key, so confirm nothing.

Your yes holds for one year, and the command names the last day. Type it again before that day. After it, AMC starts no chat on this computer until you type the command and say yes again.

On the page, an owner opens the menu under the initials, chooses **Folders** and presses **Confirm the key**. The same button stands on **Schedules**. It does the same as the first command. Keep a copy of the fingerprint outside the folder.

The page **Evidence** says under the list whether a record is missing from the chain, and when AMC looked last. Press **Check again** to repeat the check. It reads the seals of all records, not the stored texts, and everybody who may read the records may ask for it.

## What the answers mean

| It says | It means | Do this |
| --- | --- | --- |
| **Half checked** | The records fit together. AMC cannot say yet who signed them, because nobody confirmed the key of this folder. Every new folder begins like this. | Type `amc trust pin-monitor` once, then check again. |
| **The records passed the check** (exit code 0) | Nobody changed the records since AMC signed them, and the key is the one that you confirmed. | Nothing. |
| **AMC could not read all of the records** | A program typed the command, not a person at a terminal. The words are locked with the passphrase of the folder. | Give the passphrase, as below. |
| **This record does not check out** | An entry is not the same as when AMC signed it, or one is missing. AMC names the chat when it can tell which one. | Do not rely on the records yet. Type `amc verify --repair`: it shows the entry and what you can do, and changes nothing. |
| **The newest entries are gone** | This computer saw more entries here before. | When you brought back an older copy yourself, type the command that AMC names. Otherwise look for the newer copy first. |
| Another sentence | AMC found something that does not fit. | Do not rely on the records yet. Type `amc verify --repair`. |

A script needs the passphrase from you. When AMC made the passphrase itself, it is in a file of the folder:

```sh
AMC_VAULT_PASSPHRASE_FILE=.amc/local-vault-passphrase amc verify
```

On another computer, add `--expect-monitor <fingerprint>` with the number that you wrote down.
The check may name an open session. That is no fault: AMC is still running in this folder.

This works only in a folder that AMC made on this computer. For records that somebody sent you, use `amc session verify-export` or the [standalone verifier](STANDALONE_VERIFIER.md), and get the fingerprint from that person in another way than the file.

## What a check means

A signature identifies the signing key and protects the signed content against unnoticed changes.
Compare the recorder fingerprint with a trusted copy from outside the folder.
A matching signature cannot tell you whether the answer is accurate, the work was safe or a legal requirement was met.
Only work that reaches AMC can appear in these records.

## Verify with pinned keys

A signature counts only when you pinned its key. A key shipped inside a bundle, certificate, passport or release cannot vouch for it, and a ledger whose monitor key is read from the workspace being verified is unanchored. Record the fingerprints and `.pub` files when you create the workspace, outside it, then verify against them:

```sh
shasum -a 256 .amc/keys/monitor_ed25519.pub                 # record once: the monitor fingerprint
cp .amc/keys/auditor_ed25519.pub ~/amc-pins/auditor.pub     # record once: the auditor key
amc verify --expect-monitor <monitor sha256>
amc agent-loop verify <session-id> --expect-monitor <monitor sha256>
amc bundle verify run.amcbundle --pubkey ~/amc-pins/auditor.pub --expect-monitor <monitor sha256>
amc passport verify agent.amcpass --pubkey ~/amc-pins/auditor.pub
```

Exit code 0 means trusted, 1 failed (including an unpinned issuer or an unanchored ledger, with the key id to pin), and 2 means `--allow-unpinned` or `--allow-unanchored` gave an integrity-only result. Here "unanchored" means the monitor key is not pinned. `amc verify all` also reports a separate `public-anchor` check, worded "Public log anchor", which says whether a ledger checkpoint is recorded in a public transparency log ([Public anchoring](PUBLIC_ANCHORING.md)). For many keys, use a signed trust list: see [Trust lists](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/TRUST_LIST.md).

## When verification fails: `amc verify --repair`

Repair never deletes evidence. A failed signature looks the same whether a vault was re-initialized or the evidence was altered, so keep the files.

- `amc verify --repair` reruns verification, counts the errors by kind and prints a plan: the files `--apply` would move and their total size. It changes nothing. It ends with the verdict and exit code plain `amc verify` gives (UNANCHORED included), after `--apply` has repaired what it can. When only configuration signatures fail, or no ledger exists, there is nothing to archive. The words of the chats open only with the passphrase of the folder. At a terminal the command asks for it. A script names it in `AMC_VAULT_PASSPHRASE_FILE`.
- `amc verify --repair --apply` asks you to type `archive` (use `--yes` in scripts; without a terminal and without `--yes` it refuses). It moves the evidence store, and nothing else, by rename into `.amc/quarantine/<YYYYMMDDTHHMMSSZ>-<8 hex>/`: `.amc/evidence.sqlite` with its `-wal` and `-shm` files go to `evidence.sqlite*`, `.amc/blobs/**` goes to `blobs/**` and, for a JSONL workspace, `.amc/jsonl/*.jsonl` goes to `jsonl/`. `.amc/reports` and every other file stay where they are. AMC then starts a new evidence ledger. Its first record and the transparency log both name the archive.
- The folder holds `repair-plan.json` (written first, as the intent record), `repair-receipt.json` (every move with its size and SHA-256, the errors that triggered it and the legal-hold check) and `repair-receipt.json.sig`, signed by the auditor key as `REPAIR_RECEIPT`. A signature shows who wrote the receipt and that it is unchanged.
- Apply refuses with exit 2 and moves nothing when the legal-hold state is unknown or any hold is active, when the monitor key does not match `--expect-monitor` or `AMC_EXPECTED_MONITOR_FINGERPRINT`, when a planned file changed since the plan, or when signing is unavailable. If a rename fails part way (for example `EXDEV` or `EPERM`), it puts back what it moved and refuses.
- Afterwards `amc verify` and `amc verify --repair` say how many repair receipts they found and where the last one is, and warn about a quarantine folder with a plan but no receipt (an interrupted repair). This machine still remembers where the archived evidence ended: run `amc session accept-head --reason "<why>"` yourself in a terminal to accept the new ledger. [What verify can show](security/verify-limits.md) lists the steps to a full check that passes.
- To go back, stop AMC, move the new `.amc/evidence.sqlite` files aside, move each archived file to the `from` path in its receipt, then run `amc verify`. Repair cannot recover evidence that is already gone.
