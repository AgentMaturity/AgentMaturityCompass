# Find and handle data subject requests

Run these commands yourself from a terminal in an AMC workspace in owner mode. They help your organisation locate evidence and record its response. Your organisation decides what the request requires and handles any work outside the workspace.

## Find references in sessions

Run `amc session search - --json` and enter the text at the private prompt. You can also use `amc session search <query>`. The shell may keep command arguments in history, so use the prompt for private text.

Search returns session and evidence references without excerpts. It checks signed records and matches text it can read. It does not send text to a model. Use `--expect-monitor <fingerprint>` or `AMC_EXPECTED_MONITOR_FINGERPRINT` with a fingerprint saved outside the workspace to confirm the signing identity.

Check the coverage fields before relying on the results. Search refuses a history over its row or storage budget. An incomplete search exits with code 1. An empty result describes only the stores and fields the search checked.

## Open and review a signed request

1. Run `amc vault dsar open access --json`, substituting `erasure` or `rectification-note` as needed. Use `--identifiers <count>` to enter several identifiers at the private prompts. The request stores keyed digests, so AMC asks for the same identifiers again when it needs them.
2. Run `amc vault dsar search <request-id> --json` and enter the same identifiers. Review each reference and the coverage report. A text match needs a person to confirm who it concerns.
3. Run `amc vault dsar review <request-id> --json`. Use `--exclude 0:another-subject 2:uncertain` to leave hits out. Hit numbers start at zero. Other exclusion reasons are `unrelated` and `duplicate`.
4. Run `amc vault dsar report <request-id> --json` to see signed actions and outstanding work.

### Access and corrections

Run `amc vault dsar export <request-id> --json` for a reviewed access request. Enter the same identifiers and a separate export passphrase. AMC saves the encrypted package in `.amc/vault/dsar/access/`. Review the reported omissions and any records containing data about several people before sending a response.

The recipient can run `amc vault dsar open-access-package <package.json> --public-key <sender-key.pem> --out <new-file.json> --json`. They need the sender's signing public key obtained through a trusted channel. The sender can obtain the current key as the `publicKeyPem` field of `amc keys export-public --purpose artifact-seal`. For an older package, use the key that signed that package. Send the passphrase separately. AMC checks the signature and writes the decrypted data to a new private file. A saved package keeps its original passphrase.

For a correction, open a rectification-note request and run `amc vault dsar rectification-note <request-id> subject-reported-inaccuracy --json` after review. Other reasons are `source-correction-requested` and `manual-follow-up`. Signed history remains intact. Make the correction in the original system if needed and keep any additional detail in your organisation's request record.

### Erasure

Run `amc vault dsar request-erasure-approval <request-id> --agent <agent-id> --json` after review. Give each of two distinct reviewers the signed approval request and its digest. Each reviewer runs `amc approvals login --username <name> --token-file <new-file>`. They then run `amc approvals approve <approval-id> --agent <agent-id> --mode execute --reason "Reviewed erasure references" --username <name> --user-id <user-id> --roles <roles> --session-token-file <token-file> --expect-request-digest <digest>` from their own terminal. Use the identity and roles from their login receipt. Keep subject identifiers out of approval reasons.

Run `amc vault dsar erase <request-id> --json` after the approvals. Read the outcome before retrying or closing. AMC checks legal holds and retention minimums and can remove eligible retained output and rewind copies. It reports shared or unavailable objects and data it cannot remove safely. Canonical inline payloads, primary blobs and signed metadata require separate handling. These limitations also apply when compaction keeps a second copy in the signed history.

Run `amc vault dsar close <request-id> --json` to sign the record of work done and outstanding actions. Closing records the AMC workflow state.

## Follow up outside this workflow

Review workspace file contents and names, standalone checkpoints, memory stores, audit descriptions, receipts and other stores outside the search coverage. Inventory local exports and backups, and review any restore before it returns old data to use. Coordinate with anyone who received copies. Follow up on retention at model providers, MCP servers, terminal log collectors and other systems that received data.

Existing `vault dsar submit`, `status`, `list`, `complete` and `vault dsar-status` commands track older requests. Earlier files may contain plaintext identifiers. Use the signed workflow above for new requests.
