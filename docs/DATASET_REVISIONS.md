# Golden dataset revisions and portable examples

Each successful dataset edit publishes a SHA-256 revision. Existing commands still use the current set. Save the revision printed by `pin` when an evaluation must be reproducible. A pin identifies the dataset, revision and content digest. A run using that revision reports the digest in JSON.

```sh
amc dataset create support
amc dataset add-case support --prompt "Which team owns billing?" --expected "Billing" --assertion exact --splits holdout
amc dataset pin support
amc dataset history support
amc dataset show support --revision <revision>
amc dataset run support --revision <revision> --json
```

Use the example ID from `show` for later edits. Replacement retains the ID. A reviewed trace example whose content changes loses its former review attribution in the new revision. Removing an example affects later membership. Rollback publishes a new head with the selected historical contents.

```sh
amc dataset replace-case support <example-id> --expected "Billing support" --if-revision <current>
amc dataset remove-case support <example-id> --if-revision <current>
amc dataset compare support <older> <newer>
amc dataset rollback support <older> --if-revision <current>
```

A stale expected revision raises a conflict. Read the current head, compare the affected cases and apply the intended edit to the new head. A legacy dataset appears as one recoverable revision even if its version counter is larger. The first change archives the legacy bytes and original hash. Existing IDs survive and ID-less rows receive deterministic IDs. Current publication uses a per-dataset lock, complete immutable snapshots and one atomic replacement of the original JSON path. Digests allow checking content integrity. Retain the dataset directory, including hidden revision files, in backups. Power-loss durability depends on filesystem behavior.

## File import

```sh
amc dataset import support --file cases.csv --dry-run
amc dataset import support --file cases.csv --json
amc dataset import incidents --file examples.json --format examples --input-key question --expected-key answer --create-only --dry-run
amc dataset import incidents --file examples.json --format examples --input-key question --expected-key answer --create-only --json
amc dataset export incidents --revision <revision> --out snapshot.json
amc dataset import restored --file snapshot.json --format portable --create-only --json
```

Native files accept CSV with `prompt,expected` columns and JSON/JSONL with `prompt`, `input` or `question` plus an optional reference. Quoted commas, doubled quotes and quoted multiline CSV fields are preserved. The examples format also accepts saved responses containing `data.dataset_id`, `data.version_id` and `data.examples`, or JSONL rows with `id`, `input` and `output` objects. The `phoenix` format alias reads the same contract. Use `--source-id` on standalone exports to retain the source collection identity across files. Without an explicit identity, standalone structured files use their byte digest as the namespace. Per-example splits and the source export's split filter are tracked separately.

A named field maps to its text value or canonical JSON. Without a selection the structured mapping uses the whole input or reference object. Text uses trimmed exact comparison on structured imports. JSON compares decoded structures, including false and zero. Empty and whitespace-only contains/regex references fail. An exact empty reference matches a trimmed empty completion. Missing references and unsupported assertions cannot independently pass a positive assertion. A negative-only case can pass its explicit forbidden-text check. JSON comparison rejects ambiguous duplicate keys and unsupported numeric precision.

`--dry-run` returns counts, deterministic source-to-local ID mappings, omitted field names and a hash of the exact source bytes. Parsing validates the entire regular UTF-8 file before publication. The input limit is 16 MiB. The import stores selected prompts and references, split labels and source identifiers. Unmapped source metadata and private review records are omitted. Ensure the selected fields are permitted in the destination workspace. Portable export includes the permitted grading fields, optional source identifiers, the revision and a digest of exported examples.

The default import appends to the named set. Choose `--create-only` for a new destination. Repeating the same import returns its existing receipt with zero additions. A later source version with unchanged content reuses the original ID and first-seen source version. Its import receipt records the new version, input digest and included IDs. Conflicting content at a known example ID requires an explicit replacement. Local file integration works offline. Remote pagination, project-wide role management, portable signatures and signed casebook revisions use separate interfaces.
