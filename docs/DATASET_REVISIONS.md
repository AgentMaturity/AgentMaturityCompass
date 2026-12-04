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

## Resume a capture over several files

Use `--format pages` for an offline capture of one dataset version. Each page has the saved examples response shape described above. An authorized export process may split its response into pages, keeping the same dataset ID, version ID and split filter on each. The source version's examples REST operation supports version and split selection and returns a complete response. The cursor below belongs to the local import.

Keep the manifest and page files in one directory. Name the manifest and its pages with simple filename characters. Record the byte count and lowercase SHA-256 digest of each final page in source order. The following command creates the manifest for two existing, sanitized response files.

```sh
node --input-type=module - page-0.json page-1.json > manifest.json <<'JS'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const pages = process.argv.slice(2).map(file => {
  const contents = readFileSync(file);
  const sha256 = createHash("sha256").update(contents).digest("hex");
  return { file, bytes: contents.length, sha256 };
});
console.log(JSON.stringify({ schema: "amc.dataset.pages.v1", datasetId: "support", versionId: "v3", pages }, null, 2));
JS
amc dataset import gold --format pages --file manifest.json --input-key question --expected-key answer --create-only --dry-run
amc dataset import gold --format pages --file manifest.json --input-key question --expected-key answer --create-only --max-pages 1
amc dataset import gold --format pages --file manifest.json --input-key question --expected-key answer --create-only --cursor "<cursor from the previous response>"
```

The first command-line preview checks mapped rows against the destination and returns their IDs. A bounded call returns `more-pages` with a cursor and one-based next page. A missing page returns `waiting-for-page`, its cursor and exit code 2. Restore the named page from the original capture and repeat with that cursor. Keep all source pages through completion. The final call rechecks every page and publishes one revision atomically. A lost final response can be retried against that same publication. Page previews and unfinished batches write zero workspace files. Save the cursor in the calling job if it needs to resume after a restart. A lost cursor can be replaced by restarting the import from the manifest.

A cursor binds the manifest bytes, workspace, destination name and starting revision, mapping fields and creation mode. A destination created or edited between batches requires a fresh preview. Modified source bytes, repeated IDs across pages, mixed source versions and differing split filters require correction. The receipt records source version, original manifest digest, ordered page digests, per-page counts, example IDs and names of unsupported fields. The importer verifies equality to the pinned capture. The operator establishes its origin when collecting the export and digests.

Each capture accepts up to 64 pages, 16 MiB of page content in total and 10,000 examples. An empty source version can be represented by one page with an empty examples array. For a single response, the existing `examples` import is still available. This path reads local files and makes zero provider or network requests.

A local source CLI qualification on Apple Silicon with Node 22.23.0 imported 10,000 synthetic examples across ten pages (1,098,790 bytes). The preview and final import produced the same 10,000 example IDs. Preview took 2.221 seconds, validating the first three pages took 1.685 seconds, and the final atomic import took 1.774 seconds including CLI startup and JSON output. Retrying the final cursor returned the same revision, with zero additions and all 10,000 examples unchanged. Each duration describes one local run.

## Retrieve pinned pages from an authenticated source

```sh
amc dataset pull support --manifest-url https://exports.example.org/versions/v2/index.json \
  --manifest-sha256 "$EXPECTED_MANIFEST_DIGEST" --bearer-file /private/reader.token \
  --input-key question --expected-key answer --max-pages 4 --create-only --dry-run
```

Obtain the manifest digest through the approved source owner. Supply an owner-private bearer file when the endpoint requires authentication. The command fetches the same manifest and page schema described above. Each page must occupy a plain filename in the manifest directory. Remote sources use HTTPS. A literal loopback address also accepts HTTP for local qualification. Each request goes through the workspace storage egress policy. Redirects are refused.

Use the printed cursor with the same options to continue. Omit `--dry-run` to publish. A withdrawn or temporarily unavailable page returns a resumable waiting result (exit 2). Transport interruptions can be retried with the original cursor or explicit destination revision. The final call fetches and verifies the entire pinned capture within its 16 MiB envelope, even when earlier calls visited some pages. All calls have a one-minute transport deadline. Temporary downloads stay in memory. The published revision contains approved mapped examples and the manifest and page digests.
