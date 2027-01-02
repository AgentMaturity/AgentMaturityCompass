# Find and handle data subject requests

Run session search and the signed request commands yourself from a terminal in an AMC workspace in owner mode. They help your organisation locate evidence and record its response. Your organisation decides what the request requires and handles any work outside the workspace.

**The list.** With **Pro**, the settings page shows the signed requests under **Records and copies**, **Requests from people**: what each person asked for, when it came in, the day one month later, and the next command. `amc vault dsar list` shows the same in a terminal, above the requests without a signed record. A signed request names nobody: AMC keeps only a fingerprint of the name. The month is the usual time in the EU. Check which time counts for you.

## Find references in sessions

Run `amc session search - --json` and enter the text at the private prompt. You can also use `amc session search <query>`. Other processes can see command arguments, and the shell may save them in its history.

Search returns session and evidence references without excerpts. It checks signed records and matches text it can read. It does not send text to a model. Use `--expect-monitor <fingerprint>` or `AMC_EXPECTED_MONITOR_FINGERPRINT` with a fingerprint saved outside the workspace to confirm the signing identity.

Search checks up to 65,536 events, 8,192 sessions, and 64 MiB of text. It returns up to 200 references. Each searchable field has a 256 KiB limit, and each identifier can be up to 256 bytes. Search admits history files up to 256 MiB and event rows up to 1 MiB. The JSONL session records file has an 8 MiB limit. The reader visits one full event row at a time, so `peakEventRows` is 1 by construction. The event and session caps bound the verification state. Provider-backed histories are refused until their verifier can bound its own reads.

The default time limit is 3 seconds. For a larger workspace, run `amc session search - --deadline-ms 30000 --json` to allow 30 seconds. The maximum is 120 seconds. The JSON counts say how many signed rows and session records AMC checked and how many rows and sessions it searched for the text. An incomplete search exits with code 1. If AMC cannot finish authenticating the signed history or detects a change to the store, it returns no references. An empty result describes only the stores and fields the search checked.

## Open and review a signed request

1. Run `amc vault dsar open access --json`, substituting `erasure` or `rectification-note` as needed. Use `--identifiers <count>` to enter several identifiers at the private prompts. The request stores keyed digests, so AMC asks for the same identifiers again when it needs them.
2. Run `amc vault dsar search <request-id> --json` and enter the same identifiers. Use `--deadline-ms` if you need more time. Check the signed coverage counts and each reference. A text match needs a person to confirm who it concerns.
3. Run `amc vault dsar review <request-id> --json` after inspecting the results. A coverage failure stops review even with `--acknowledge-omissions`. If AMC ran out of time, retry with `--deadline-ms`. If AMC could not verify the history, resolve that problem before retrying. Use `--exclude 0:another-subject 2:uncertain` to leave hits out. Hit numbers start at zero. Other exclusion reasons are `unrelated` and `duplicate`.
4. Run `amc vault dsar report <request-id> --json` to see signed actions and outstanding work.

AMC can finish checking the history while leaving out archived or pruned content, oversized fields, unsafe row addresses, matches beyond the 200-reference limit, or sessions with a current quarantine. The coverage report names how many sessions were skipped and lists IDs safe to display. AMC does not search those sessions' content. An unresolved eligible finding stops the search and points to `amc session verify --orphans` and `amc session verify --quarantine SESSION_ID`.

Review these omissions and add `--acknowledge-omissions` to sign the review. The review records each reason, its count and any safe addresses. The report marks those entries “not searched by AMC; check by hand.” Automatic erasure needs complete reference history, so a quarantine leaves erasure for manual handling. If you reach 200 references, search one identifier at a time with `amc session search -` or open a separate signed request for each identifier. If the list of omission addresses exceeds the signed record limit, review stops and the search reports a coverage failure.

### Access and corrections

Run `amc vault dsar export <request-id> --json` for a reviewed access request. Enter the same identifiers and a separate export passphrase. Use `--deadline-ms` if the export needs more time to recheck the references. AMC saves the encrypted package in `.amc/vault/dsar/access/`.

The package is a signed index of where the identifier occurs. It contains evidence references, matching values and the acknowledged omission list marked “not searched by AMC; check by hand.” Use it to assemble the response. Use `amc session export` for session content, and review omissions and any records containing data about several people before sending a response.

The recipient can run `amc vault dsar open-access-package <package.json> --public-key <sender-key.pem> --out <new-file.json> --json`. They need the sender's signing public key obtained through a trusted channel. The sender can obtain the current key as the `publicKeyPem` field of `amc keys export-public --purpose artifact-seal`. For an older package, use the key that signed that package. Send the passphrase separately. AMC checks the signature and writes the decrypted index to a new private file. A saved package keeps its original passphrase.

For a correction, open a rectification-note request and run `amc vault dsar rectification-note <request-id> subject-reported-inaccuracy --json` after review. Other reasons are `source-correction-requested` and `manual-follow-up`. Signed history remains intact. Make the correction in the original system if needed and keep any additional detail in your organisation's request record.

### Erasure

After review, sign in with `amc approvals login --username <name> --token-file <new-file>`. Run `amc vault dsar request-erasure-approval <request-id> --agent <agent-id> --session-token-file <token-file> --json`. AMC records the requester account.

Erasure needs two separately signed-in reviewer accounts, neither of them the requester. Have each reviewer inspect the acknowledged omissions in `amc vault dsar report <request-id> --json` and compare `review.omissionDigest` with `authorizationIntent.omissionDigest` in the signed approval request. Use `approval.requestBindingDigest` from the request report for the approval command. Each reviewer signs in with `amc approvals login` and runs `amc approvals approve <approval-id> --agent <agent-id> --mode execute --reason "Reviewed erasure references" --username <name> --user-id <user-id> --roles <roles> --session-token-file <token-file> --expect-request-digest <digest>`. Use the identity and roles from the login receipt. Keep subject identifiers out of approval reasons.

The approval workflow requires one requester account and two distinct reviewer accounts. Later verification checks the signed reviewer IDs and recorded authentication against the approval rules. A holder of the workspace signing keys can create a matching set of records. Confirming the reviewers against the user registry or establishing that two different people approved the request takes separate evidence.

Run `amc vault dsar erase <request-id> --json` after the approvals. Read the outcome before retrying or closing. AMC checks legal holds and retention minimums and can remove eligible retained output and rewind copies. It reports shared or unavailable objects and data it cannot remove safely. Canonical inline payloads, primary blobs and signed metadata require separate handling. These limitations also apply when compaction keeps a second copy in the signed history.

Erasure still uses a separate whole-history check for shared references. Its automatic removal path is limited to 2,048 events and 1,000 sessions. A larger history can be searched and reviewed, and AMC will report when it cannot complete that removal check.

If erasure stops before recording an outcome, retry the same request. AMC rechecks legal holds and retention before recording recovery from an unfinished, signed intent. A recovered outcome means the object is absent after an interrupted attempt. AMC cannot confirm that this request removed it. The request still reports `payload-missing` when its input cannot be rebuilt.

Run `amc agent-loop verify <session-id>` with the monitor fingerprint saved outside the workspace or a trusted key from your trust list. If a signed request erased that exact input, AMC lists the input reference, the request ID and the recorded erasure time. For repeated erasures, AMC lists each signed removal and marks the most recent. If the input is absent and the other checks pass, the command reports `verified-with-erasure` and exits 3. `--accept-erasure` lets an audited script exit 0 in that case. The report still has `ok: false` and counts the affected request as unavailable for reconstruction.

If a backup restores the input, AMC checks the bytes. The request can be rebuilt when the bytes match. When the other checks pass, the report has `restored-after-erasure` and `ok: false` and exits 3 even with `--accept-erasure`. If another session was quarantined, the report shows both findings and exits 3 regardless of the acceptance flags, provided the other checks pass. An erasure record without an independently trusted monitor key triggers a warning and exit 1. Unexplained absences and failed or interrupted removals also exit 1.

Validation packages leave out a session with an erased input or an erased input that is present again and say so. Monitoring leaves out a session whose request cannot be rebuilt after erasure; it names the erasure only for sessions it checks against the full ledger, and it counts a restored input as ordinary evidence. See [recorded run verification](NATIVE_HEADLESS.md#verify-a-recorded-run).

Run `amc vault dsar close <request-id> --json` to sign the record of work done and outstanding actions. Closing records the AMC workflow state.

### Primary payloads stay in place

AMC does not erase primary session payloads. A primary payload is the content a signed session row records: a message, a model answer, a tool result. AMC stores it either inline in the row or as a separate file under `.amc/blobs/` that the signed row names by path and digest. `amc vault dsar erase` reports a hit in a primary payload (search field `inline` or `blob`) as `held` when a legal hold covers the session, as `retention-conflict` when a retention minimum applies, and otherwise as `manual-action` with the reason `signed-row-retained`. It never removes the file.

Inline payloads are part of the bytes the row hash covers. Removing one while keeping the chain verifiable needs a different ledger row format, and that change is outside the current design.

Primary blob files stay for the following reasons, all of which are recorded as open work under HP-44 in the harness-papers plan:

- Every full ledger check treats a missing primary blob as a failed workspace, not a failed session. `amc verify`, `amc agent-loop verify`, session resume, session compaction, retention runs, backups, bundles, audit packets and assurance runs all stop or warn on it. AMC has no signed record that these checks accept as an explanation for a missing primary blob, and each of them would need its own decision on how to report one.
- The erasure lookup in `amc agent-loop verify` recognises only retained attachment output. It cannot yet show a removed primary blob as `verified-with-erasure` or a returned one as `restored-after-erasure`.
- Unencrypted primary blobs are named by their content digest and shared by every row with the same bytes. They are written without a lock, so AMC cannot prove that no other row starts to use the file between its check and the removal.

Do not delete a primary blob file by hand to answer a request. The next full ledger check fails for the whole workspace, and that stops session resume, retention, backups and verification for every session until the file returns. Restrict access to the workspace, record the request outcome and handle the copy with the owner of the record instead. Backups, snapshots, exported bundles and session exports hold further copies of the same payloads.

## Follow up outside this workflow

Review workspace file contents and names, standalone checkpoints, the names that people gave their chats in Studio (sealed in `.amc/studio-native-tasks/`), memory stores (including reasoning memory held for review; see [REVIEWED_MEMORY.md](REVIEWED_MEMORY.md#subject-requests)), the lines people told AMC about themselves (one file for each person in the AMC home folder, outside every workspace; see [ABOUT_YOU.md](ABOUT_YOU.md)), audit descriptions, receipts and other stores outside the search coverage. Inventory local exports and backups, and review any restore before it returns old data to use. Coordinate with anyone who received copies. Follow up on retention at model providers, MCP servers, terminal log collectors and other systems that received data.

Existing `vault dsar submit`, `status`, `list`, `complete` and `vault dsar-status` commands track older requests. They run without a terminal for people and owner scripts, including CI. They now refuse callers with known agent markers or workspaces in agent mode because their output can include plaintext identifiers. Use the signed workflow above for new requests.

Someone with direct access to write ledger rows can create conflicting request session IDs, including legacy `dsar-<id>-N` IDs, and prevent a request from opening.
