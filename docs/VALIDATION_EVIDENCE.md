# Evidence packages for validation review

Use an evidence package to give a reviewer the records AMC can tie to one agent and a specific set of controls. Reviewers determine which requirements apply, assess the records against their own protocols, and make any formal decisions.

## Build and review a package

Run the build from the agent's workspace and select its agent ID.

```bash
amc audit binder validation build --type iq-oq-pq --agent my-agent --since 2026-11-01 --out ./review.json
amc audit binder validation verify ./review.json --pubkey ./reviewer-trusted-auditor.pem --binder ./review.html
amc audit binder validation verify ./review.json --pubkey ./reviewer-trusted-auditor.pem --against ./workspace
```

`--since` accepts a UTC date or an RFC 3339 timestamp ending in `Z` and includes evidence from that point onward. `--out` names a fresh JSON file inside the workspace. The build writes the signed package there and a print-ready HTML binder beside it. `--json` requests machine-readable command output.

Open the HTML binder locally or print it to PDF. Keep the original JSON and HTML together when sharing them. The assessed workspace issues the package with its own auditor key. The package has no independent countersignature. Obtain the auditor public key through a trusted channel or use an independently trusted signed list.

Offline verification checks the admitted signer’s signature, that the signed content is unchanged, and whether the stated rules derive the reported control states from the included references. These checks cannot establish that the referenced evidence exists or is genuine. The binder embeds the digest of the canonical package content before the package and binder digests are attached. `--binder` checks that the supplied HTML is exactly the binder derived from the signed JSON, including its control states. The JSON signature covers both digests. Rebuild packages issued with the earlier v1 format to use these checks.

`--against` reruns the evidence checks for the signed agent and time window, using the named workspace's available records. It carries forward the package's recorded applicability decision. Verification reports each changed control and exits 1 on a difference. This comparison does not publish files. Retention, key admission and current configuration can affect what it finds. A matching comparison does not establish independent provenance for machine-only keys.

The JSON and binder show the fingerprints of the ledger-row, configuration and auditor keys, their admission basis, and the trust-list results. The label **Issuer’s statement** covers an independent pin, a machine key record, or an unavailable anchor. **Recorded signed trust-list entry** identifies the list the issuer used to admit a key. The reviewer can check that entry against their own trusted list. Older v2 packages lack these labels and their anchor records should be read as the issuer’s statements. Evidence from a revoked or distrusted key is refused. For independent pins at build time, use `--expect-monitor <sha256>` for the ledger key or `--pubkey <file>` for the configuration key. Use `--trust-list <file>` and `--trust-root <sha256>` to supply a signed list and its independently obtained root.

## Select a layout

| `--type` | Use it for | Records the organisation supplies |
| --- | --- | --- |
| `iq-oq-pq` | The common installation, operational and performance qualification structure for computerised systems. | The signed release bundle the host was installed from and its independently obtained release key (see "Bind the package to the installed release"), any separate electronic-signature workflow and its tests, and the intended workload with acceptance criteria and a periodic review. |
| `sr-11-7` | Model-risk topics for SR 11-7 review. Check every topic reference against the source. | Model register, intended use and limits, development choices, independent review, monitoring responsibilities and official change history. |
| `annex-iv` | Technical documentation evidence organised by the nine points of EU AI Act Annex IV. | The system description, development and data records, capability and oversight instructions, performance metric rationale, risk management, change records, standards and technical solutions, declaration of conformity and post-market monitoring plan. |

Package rows paraphrase framework sections. A row marked **wording to be checked against the source** identifies a citation the reviewer should check before relying on the wording. For Annex IV, **to be supplied by the provider** is a placeholder for an organisation record. The provider supplies that content and assesses applicability.

## Read the control states

| State | Meaning |
| --- | --- |
| Evidenced | AMC found verified references for every listed evidence requirement. |
| Partially evidenced | AMC found a verified reference and lists the requirements still missing. |
| Not evidenced | AMC found no verified reference supporting the requirement. |
| Not applicable | A recorded human decision gives the reason and the person's identity. |
| Failed | A verified reference records a violation for that control. |

References name the source and its SHA-256 fingerprint. Depending on the source, they can also show session row bounds, suite and criterion verdicts, approval records, harness fingerprints, organisation floor identity, retention settings or signed diagnostics. The binder lists refused or unverifiable records alongside the unmet requirements. Finite runtime observations apply to the agent, configurations and cases exercised in those records.

Session references require acceptance by the same full verifier as `amc agent-loop verify`. The OQ change-detection row is an in-memory self-check at build time. Related controls use the existing AMC mappings to evaluate bound ledger events, including denied audit types and applicable findings recorded in the workspace system session.

The selected window allows up to 4,000 event rows, 16 MiB of event rows and 256 sessions per backend. Only rows inside the window count, including rows from long-running system sessions. At 50 selected rows per session, the row limit allows up to 80 sessions before other selected activity or the byte limit reduces capacity. If the window exceeds a limit, the error names the session and the limit. Use a narrower `--since` to select fewer rows or sessions.

A window with operations evidence alone checks the selected signatures and any required session seals. The package captures selected rows and diagnostic receipts in a private SQLite snapshot bounded to 64 MiB across the database and any journal or write-ahead log. A smaller `--since` reduces selected evidence while the snapshot still covers the entire database. The independent native agent-run verifier authenticates retained workspace history when native evidence is selected. The package matches that proof to the capture and refuses evidence if the input files changed during the build. If the verifier reports an open or interrupted session blocking native evidence, the package names it. Close or seal the named sessions and rebuild. That bound is on the whole evidence database, not on the window: a workspace whose `evidence.sqlite` is larger than 64 MiB cannot produce a package, whatever `--since` says, until the limit is raised in a later release or the ledger is archived under the retention policy.

In an isolated synthetic SQLite build with a year of history, a 30-day window took about 1.2 seconds for 1,440 selected operations rows. With one 50-row native session per day in the same history, it took about 10.4 seconds for 2,940 selected rows. The native build also checked the full retained ledger. Record sizes, retention and the machine affect these timings.

## Bind the package to the installed release

An `iq-oq-pq` package always records the running build: the AMC version, Node version, platform, processor architecture, Node module ABI and, for an npm installation, a digest over every file of the installed AMC package outside its own `node_modules`. AMC computes no identity for native modules, and the package says so.

To bind the package to a signed release, pass the `.amcrelease` bundle the host was installed from and the release public key obtained through a trusted channel.

```bash
amc audit binder validation build --type iq-oq-pq --agent my-agent --out ./iq.json \
  --release ./agent-maturity-compass-1.2.0.amcrelease --release-pubkey ./amc-release-signing.pub
```

The build verifies the bundle offline with the same checks as `amc release verify`, then extracts the npm package from the verified bundle and compares every file in it with the installed bytes. The package records the bundle digest, the manifest digest, the release version, commit, tag and SBOM digest, the release key and its admission, and the counts and first paths of changed, missing and extra files. The installation section reaches one of three outcomes, and the `iq-installation` control follows it:

| Outcome | When | Control |
| --- | --- | --- |
| Bound to a verified signed release | The release signature verifies under an admitted release key, every artifact digest matches, the release version is the running version and every installed file matches the signed npm package. | Evidenced, unless other requirements are missing |
| Not a qualified installation | No bundle was supplied, the bundle or the npm package inside it could not be read, the build has no on-disk npm package (a single binary or a source checkout), the installed files could not be read, or the release key was not admitted. The statement reads "Development or unverifiable build: not a qualified installation." | Not evidenced, with the reason listed |
| Release verification failed | A check ran and disagreed: a bad signature, a revoked or distrusted key, an artifact digest mismatch or an artifact missing from the bundle, a different version, installed bytes that differ from the release, or an installed package larger than 20,000 entries or 512 MiB. | Failed |

AMC never reports a qualified installation when the release signature could not be checked against an admitted key. The comparison covers the AMC package only. Dependencies installed under `node_modules` are not covered. No network is used. `--against` carries the installation record forward from the package and says so; it does not check the comparing machine's installation.

## Model provider records

Every new package records each model provider the agent used, in a **Model providers** section of the JSON and the binder. Each field group is labelled with where it came from.

- **Observed in signed session evidence**: the models that completed requests in the window, taken from verified `request/response` rows joined to their signed `request/header` rows. For each model the record gives the endpoint origin and route configuration digest recorded in the request header, the number of completed requests, the first and last request times and the first and last header row identifiers.
- **Declared by the workspace**: the route in the signed workspace configuration, the processor record from the signed register at `.amc/dataflow/processors.yaml` (processor, legal name, data-handling contracts with their effective and expiry dates) and the residency declaration from the signed register at `.amc/residency/destinations.yaml` (destination, jurisdiction, region and transfer basis). The processor register holds no review date, and the record says "not held in the signed register". Both registers must verify under the workspace configuration key the package captured.

A provider that served requests without a matching signed processor record, without a contract in effect on the build date, or without a single residency declaration with a region is listed with a named gap. So is a completed response that cannot be tied to a signed request header, and so is any session in the window whose chain did not verify, because a provider it used would otherwise be missing from the records. The `sr-model-inventory` and `annex-iv-1` controls in new packages require a provider record for each provider that served requests. Any gap leaves that requirement unmet, so the control is at most partially evidenced, and the gap appears under the control and in the provider section. No credentials, request headers, API key names or request content enter the record.

The content digest and signature cover both sections, and each control that asks for them must carry exactly what the section derives, so verification detects a section changed or removed after signing. No IQ control asks for provider records, so in an IQ package the provider section is covered by the signature alone: a section the signer changed and signed again is not detected there. Packages built before these sections existed still verify, which means a package signed without the sections reads as an earlier package. `--against` rebuilds the provider section from the named workspace and reports a change as `provider-records`.

## Include suite results

Run the suite for the same agent and keep the file written by `--out`.

```bash
amc eval suite run ./review-suite.yaml --agent my-agent --provider my-provider --out ./suite-results.json
```

The signed run receipt can preserve an aggregate failure by itself. To include measured criteria and positive workload evidence, find the `runId` in `suite-results.json` and place the exact file at `.amc/validation/suite-results/<runId>.json`. The builder checks its bytes against the signed receipt and verifies the recorded attempt sessions. It labels stand-in runs and unresolved attempts as context. A reviewer supplies the workload protocol and confirms that it represents the deployment.

New diagnostic runs publish a signed failure receipt for the assessed agent. It preserves a recorded diagnostic failure if the display report is later removed. Later diagnostics exclude these bookkeeping receipts from their evidence. Validation packages resolve the subject of a derived policy finding from its signed source rows. Older diagnostics without a failure receipt require their original sealed report to establish an agent-scoped failure. The fallback report scan is bounded by file count and bytes. Reaching that bound leaves supplemental diagnostic report evidence unverified. The signed receipt query uses the selected window.

## Record a decision about applicability

An interactive operator with an active AMC owner or auditor login can record a control as not applicable. Copy the control ID from a built package and describe why the requirement does not apply to this deployment.

```bash
amc audit binder validation build --type iq-oq-pq --agent my-agent --out ./review-with-decision.json \
  --not-applicable oq-signing --reason "Our intended use does not record electronic signatures." \
  --session-token-file ./reviewer-token
```

The package records the reason, the person's identity and the time. The decision belongs to that package. A verified violation still appears as failed.


## Use with a GRC export

`amc export grc --with-validation-evidence` collects `controls[].controlEvidence` for the selected sealed diagnostic run's agent and time window. It uses the same reference fields, evidence states and remaining requirements as a package control. Without the flag, the command skips validation evidence collection. See the [GRC export guide](GRC_EXPORT.md).
