# AMC Methodology Crosswalk

**Experimental.** A named expert has yet to review these mappings. Use them to prepare questions for your reviewer. Your team must determine which requirements apply to your deployment.

Use this guide to ask for evidence about one agent, one deployment and a specific period. A team that collects signed records can show an independent reviewer which key signed each record and whether its contents changed. The reviewer still needs to check what happened outside the recorder and whether the outcome was correct.

**Example.** An assistant drafts a reminder. A reviewer declines delivery. AMC records the draft, the request and the decision. A separate delivery log would help establish whether anyone actually sent the reminder. A record of refusal alone leaves that question open.

## How to read this

1. Record the agent ID, model, deployment version, policy revision, time interval and expected actions. Identify each system that can act outside AMC.
2. Distinguish a **self-reported** answer from an action **observed** by a named recorder. A signed self-report still describes what someone claimed. Keep the source and limitations beside the record.
3. Verify the bundle using keys saved through a separate channel. For an **independently checked outcome**, compare the event IDs with an independent source, such as a delivery register, and record who checked it.
4. If a control lacks trustworthy evidence, mark it `NOT_EVALUATED` for the review. A missing record can reflect incomplete capture. Keep recording gaps and failed checks visible.

## What a level means

The [scoring methodology](SCORING_METHODOLOGY.md) describes the rules for each question. Most questions in the current diagnostic can reach only L1. A self-reported answer can reach at most L1. Use the report's question-level reasons, evidence links and excluded items to interpret the score.

| Level under review | What to examine |
|---|---|
| L0 | Identify what evidence is absent, rejected or out of scope. |
| L1 | Separate declarations and practice results from observed actions. |
| L2 | Check the agent identity, eligible records and evidence rule for each question. |
| L3 | Look for repeatable results across the required sessions and dates. Review failures as well as successes. |
| L4 | Inspect monitoring coverage, changes in behavior and how operators handled exceptions. |
| L5 | Verify the supported question's complete criteria and the external records available for comparison. |

The table gives review prompts. A level alone establishes neither operating effectiveness nor regulatory approval. A missing independent record remains a gap at every level.

## Frameworks

These examples suggest questions for a reviewer. Scope, jurisdiction and the edition in force require a separate determination. Source links checked 15 December 2026.

### EU AI Act

For systems subject to [Article 12](https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-12), compare the planned logging coverage with actual records throughout operation. Ask which risks can be reconstructed, how gaps are detected and which additional records the specific use requires.

### NIST AI RMF

Use the [NIST framework](https://www.nist.gov/itl/ai-risk-management-framework) to organize a discussion of responsibilities, operating context, measurement and risk treatment. Pair a test result with the risk it addressed and the follow-up decision.

### ISO/IEC 42001 (AIMS)

Use [ISO's description of an AI management system](https://www.iso.org/standard/42001?browse=ics) to frame the review. Compare the event records with organizational policies, responsibility assignments, review minutes and corrective actions.

### SOC 2 (Trust Services Criteria)

For a [SOC engagement](https://www.aicpa-cima.com/resources/landing/system-and-organization-controls-soc-suite-of-services), ask the assessor which controls, services, time periods and samples are in scope. Compare policy changes, authorization decisions and alerts with the organization's independent records.

### OWASP LLM Top 10

For a chosen [OWASP risk](https://genai.owasp.org/llm-top-10/), keep the scenario, agent version, actual response, observed effect and grading method together. A keyword match can help triage a case. Confirm the effect separately.

### MITRE ATLAS

Use [ATLAS](https://atlas.mitre.org/) to label the behavior under review. Check whether the recorder observed the action, whether the policy intervened and which events would go unseen.

### GDPR

Review the data collected, access rules, retention and deletion with the responsible privacy lead against the [regulation](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng). A sample can expose personal data. Limit the export to permitted records and check all payloads before sharing.

### AIUC-1

AMC has no reviewed AIUC-1 mapping for this export. The publisher's [evidence list](https://standard.aiuc-1.com/evidence) distinguishes recording activity, tracing steps and protecting stored logs. Ask an assessor which evidence is acceptable for the relevant version. Keep the control unevaluated until that review is complete.

## Pulling the evidence

Start in the workspace. Use an authorized owner account for the binder. Choose a run inside the review period and use new output paths. The framework report is a starting point for investigation. Inspect its individual references and reasons before sharing.

```sh
amc compliance report --framework EU_AI_ACT --window 30d --out review.json
amc audit binder create --scope workspace --out review.amcaudit
amc bundle export --run latest --out evidence.amcbundle
```

Give the reviewer the expected public key and monitor fingerprint independently of the bundle. The following example assumes a locally saved public key and a separately recorded monitor fingerprint in the environment.

```sh
amc bundle verify evidence.amcbundle --pubkey recorded-auditor.pub --expect-monitor "${AMC_EXPECTED_MONITOR_FINGERPRINT:?}"
```

Keep the verification output, the version of AMC used to verify, the selected records and the unresolved questions. A signature can survive an omission from the original recording. Compare the end of the history with a separately retained checkpoint. See [verification limits](security/verify-limits.md).
