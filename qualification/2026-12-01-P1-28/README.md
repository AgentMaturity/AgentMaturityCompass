# G14 — OSCAL exchange qualification (slice 14a)

On 2026-12-01, the exporter on merged `main` commit `380e4bcdca03a1eb8d44d9f2d158db24ebeca64e`
produced all three OSCAL 1.2.3 models from the shipped catalog, a compiled and locally signed plan, and
AMC-evaluated and locally signed results. The unchanged exports passed the pinned official NIST 1.2.3
JSON schemas using check-jsonschema. IBM compliance-trestle imported and validated all three and
resolved the profile to exactly the selected catalog controls. No exporter fix was needed.

## Reproduce

Run from the repo root with Node 22, installed pnpm dependencies, Python 3.10+ and jq. Build with
`pnpm run build`, then export all three models and the loss report with one command:

```sh
out="$(mktemp -d)/export"
node scripts/qualify-oscal.mjs "$out"
```

The script uses the synthetic finance planning fixture (its review labels are not human approvals), never activates
the plan, and deletes its isolated workspace and ephemeral signing keys. It repeats the export on the same inputs
and compares all four files byte for byte. New runs have fresh evaluation times and keys; hashes below identify the
recorded run, not universal golden files. The script checks catalog and assessment link targets, applicable and
excluded decisions, loss counts, and missing/unverified evidence with no findings. Existing OSCAL tests separately
cover the synthetic claim boundary (observation only; synthetic pass/fail is rejected); the decisive evaluator suite
exercises the synthetic producer ceiling.

Run the independent checks on those exact, unmodified outputs:

```sh
set -e
tools_dir="$(mktemp -d)"
python3 -m venv "$tools_dir"
"$tools_dir/bin/pip" install 'check-jsonschema==0.38.2' 'compliance-trestle==5.0.0'
export PATH="$tools_dir/bin:$PATH"
check-jsonschema --version
for model in catalog profile assessment-results; do
  printf '%s: ' "$model"
  check-jsonschema --regex-variant default \
    --schemafile "spec/vendor/oscal/1.2.3/oscal_${model}_schema.json" "$out/$model.json"
done
trestle_dir="$(mktemp -d)"
trestle version
trestle init -tr "$trestle_dir"
for model in catalog profile assessment-results; do
  trestle import -tr "$trestle_dir" -f "$out/$model.json" -o g14
  printf 'import %s exit=0\n' "$model"
done
trestle validate -tr "$trestle_dir" --all
(cd "$out" && trestle author profile-resolve -tr "$trestle_dir" -n g14 -o resolved)
jq -nr --slurpfile p "$out/profile.json" --slurpfile c "$trestle_dir/catalogs/resolved/catalog.json" '
  $p[0].profile.imports[0]["include-controls"][0]["with-ids"] as $expected |
  [$c[0].catalog | .. | objects | .controls? // empty | .[] | .id] |
  if sort == ($expected|sort) then "Resolved exactly \(length) selected controls" else error("Control selection differs") end'
```

Trestle 5.0.0 uses OSCAL 1.2.1 models; it is the independent consumer, not the 1.2.3 schema authority.
It looks up the relative `catalog.json` import from the command's working directory (from the repo
root it exited 1 with `Cache get failure for catalog.json`). Resolve from the output folder without
rewriting the profile. Its advisory link scanner only recognizes v4 UUID references, while AMC's
stable UUIDs are v5. The harness verifies the catalog citation fragments and assessment plan-resource
fragment directly. The profile also carries supplemental, unlinked plan and lock metadata resources.

## Captured output

Executable checks, all exit 0:

```text
Test Files  3 passed (3)
     Tests  59 passed (59)
Test Files  1 passed (1)
     Tests  25 passed (25)
```

```text
  2 control results: 0 satisfied, 0 not-satisfied, 2 not evaluated, 0 self-reported passes (observation only, no finding)
  Plan signature checked against this workspace's auditor keys: a local audit trail, not portable trust.
  Results signature (CONTROL_RESULT) checked against this workspace's auditor keys: a local audit trail, not portable trust.
5ef470a296c6fb21ed44c6d61e4d8a312a8e66a61145678f681a1955bf0d5d47  catalog.json
ab02f5b366db54f722ee57d24831ce27cdc7e3d02f00a756f9321e47204ce526  profile.json
7ab0fa8d7891d32e2973863e5b894f93c92732be3f1462b10ccea88878878516  assessment-results.json
af7e019192abef392897d60cdf93ec005c56be23fd18967d89e10df3e54778be  oscal-loss-report.json
Byte-identical repeat: 4 files; 95 catalog controls, 48 applicable, 24 excluded/unresolved.
Assessment L0-DAT-01: missing and unverified evidence, 2 not-evaluated observations, 0 findings.
```

```text
check-jsonschema, version 0.38.2
catalog: ok -- validation done
profile: ok -- validation done
assessment-results: ok -- validation done
Trestle version v5.0.0 based on OSCAL version 1.2.1
import catalog exit=0
import profile exit=0
import assessment-results exit=0
trestle.core.links_validator:73 WARNING: Resources have 1 uuids and 1 are not referenced by model.
VALID: Model /home/ubuntu/g14-trestle-final/assessment-results/g14/assessment-results.json passed the Validator to confirm the model passes all registered validation tests.
trestle.core.links_validator:73 WARNING: Resources have 74 uuids and 74 are not referenced by model.
VALID: Model /home/ubuntu/g14-trestle-final/catalogs/g14/catalog.json passed the Validator to confirm the model passes all registered validation tests.
trestle.core.links_validator:73 WARNING: Resources have 2 uuids and 2 are not referenced by model.
VALID: Model /home/ubuntu/g14-trestle-final/profiles/g14/profile.json passed the Validator to confirm the model passes all registered validation tests.
Resolved exactly 48 selected controls
```

This qualifies format exchange and profile resolution only. The assessment's `import-ap` references
AMC's signed plan identity in back-matter, not an OSCAL assessment plan or SSP. The run is neither a
compliance statement, independent review, nor AIBOM qualification.
