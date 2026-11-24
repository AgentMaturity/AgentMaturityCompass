# Evidence packages for validation review

Use an evidence package to give a reviewer the records AMC can tie to one agent and a specific set of controls. Reviewers determine which requirements apply, assess the records against their own protocols, and make any formal decisions.

## Build and review a package

Run the build from the agent's workspace and select its agent ID.

```bash
amc audit binder validation build --type iq-oq-pq --agent my-agent --since 2026-11-01 --out ./review.json
amc audit binder validation verify ./review.json --pubkey ./reviewer-trusted-auditor.pem --binder ./review.html
```

`--since` accepts a UTC date or an RFC 3339 timestamp ending in `Z` and includes evidence from that point onward. `--out` names a fresh JSON file inside the workspace. The build writes the signed package there and a print-ready HTML binder beside it. `--json` requests machine-readable command output.

Open the HTML binder locally to review the controls, or use your browser's print dialog to save it as PDF. Keep the original package and HTML together when sharing them. Obtain the workspace auditor public key through a trusted channel before verifying the package offline. The signature authenticates the package bytes and the digest of the HTML. Supply `--binder` to check the exact HTML bytes as well.

The evidence references identify records AMC checked when building the package. A subsequent build checks the records available at that time. Retention or changes to those records can affect its results.

## Select a layout

| `--type` | Use it for | Records the organisation supplies |
| --- | --- | --- |
| `iq-oq-pq` | Installation, operation and performance evidence for computerised systems, organised in the GAMP 5 style. | Release verification tied to the installed bytes, any separate electronic-signature workflow and its tests, and the intended workload with acceptance criteria and a periodic review. |
| `sr-11-7` | The historical model-risk documentation layout of SR 11-7. | Model register, intended use and limits, development choices, independent review, monitoring responsibilities and official change history. |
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

## Include suite results

Run the suite for the same agent and keep the file written by `--out`.

```bash
amc eval suite run ./review-suite.yaml --agent my-agent --provider my-provider --out ./suite-results.json
```

Find the `runId` in `suite-results.json` and copy the exact file into `.amc/validation/suite-results/<runId>.json` before building the package. The builder checks the file against the signed run receipt and verifies the recorded attempt sessions. It labels stand-in runs and unresolved attempts as context. A reviewer still supplies the workload protocol and confirms that it represents the deployment.

## Record a decision about applicability

An interactive operator with an active AMC owner or auditor login can record a control as not applicable. Copy the control ID from a built package and describe why the requirement does not apply to this deployment.

```bash
amc audit binder validation build --type iq-oq-pq --agent my-agent --out ./review-with-decision.json \
  --not-applicable oq-signing --reason "Our intended use does not record electronic signatures." \
  --session-token-file ./reviewer-token
```

The package records the reason, the person's identity and the time. The decision belongs to that package. A verified violation still appears as failed.


## Use with a GRC export

`amc export grc` includes `controls[].controlEvidence` for the selected diagnostic run's agent and time window. It contains the same reference fields, evidence state and remaining requirements as a package control. The original diagnostic claim, labels and SARIF findings keep their existing meaning. The manifest hash includes the added evidence fields.
