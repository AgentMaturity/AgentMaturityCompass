import { mappingEntry } from "./mappings/mappingEntry.js";
import type { ValidationControlSpec, ValidationRequirement } from "./validationControlEvidence.js";
import { validationMappings } from "./validationMappingEvidence.js";

export const validationTypes = ["iq-oq-pq", "sr-11-7", "annex-iv"] as const;
export type ValidationType = typeof validationTypes[number];

const evidence = (label: string, ...kinds: string[]): ValidationRequirement => ({ label, kinds });
const manual = (label: string): ValidationRequirement => ({ label });
const provider = (label: string): ValidationRequirement => ({ label, provider: true });

const relatedMappings: Record<string, readonly string[]> = {
  "oq-guard": ["soc2_security", "soc2_privacy"], "oq-approval": ["euai_art14_human_oversight"],
  "oq-signing": ["euai_art12_record_keeping"], "pq-monitoring": ["iso42001_clause_9_performance_evaluation"],
  "sr-monitoring": ["nist_measure"], "annex-iv-3": ["euai_art14_human_oversight", "euai_art10_data_governance"],
  "annex-iv-4": ["euai_art15_accuracy_robustness"], "annex-iv-5": ["euai_art9_risk_management"],
  "annex-iv-9": ["euai_art72_post_market_monitoring"]
};

function controlFor(framework: string) {
  const mapping = mappingEntry(framework);
  return (id: string, category: string, section: string, description: string,
    requirements: readonly ValidationRequirement[]): ValidationControlSpec => ({
    mapping: mapping({ id, category, description, packs: [],
      requirements: [{ type: "requires_evidence_event", eventTypes: ["artifact", "review", "test", "audit"], minObservedRatio: 1 }] }),
    section,
    requirements,
    relatedMappings: validationMappings(...(relatedMappings[id] ?? [])),
    wordingToCheck: true
  });
}

const iq = controlFor("IQ_OQ_PQ");
const installationOperationPerformance: readonly ValidationControlSpec[] = [
  iq("iq-installation", "IQ — Installation and release", "21 CFR § 11.10(a), (k); EU GMP Annex 11 § 4",
    "Identify the installed build and retain its installation and controlled release records.", [
      // HP-41: labels unchanged so earlier packages still derive the same states; a bound release satisfies both.
      evidence("Installed AMC build identity", "installed-version", "installed-release"),
      evidence("Release verification tied to the bytes installed on this host", "installed-release")
    ]),
  iq("iq-configuration", "IQ — Configuration and organisation floor", "21 CFR § 11.10(k); EU GMP Annex 11 §§ 4, 10",
    "Record the signed configuration and the minimum settings set by the organisation.", [
      evidence("Signed configuration files", "signed-config"), evidence("Active signed organisation floor", "floor")
    ]),
  iq("iq-retention", "IQ — Record retention settings", "21 CFR § 11.10(c), (e); EU GMP Annex 11 §§ 7, 17",
    "Record the retention settings for records and their audit trails.", [evidence("Signed retention settings", "retention")]),
  iq("oq-guard", "OQ — Guard denials", "21 CFR § 11.10(f)–(h); EU GMP Annex 11 §§ 4, 12",
    "Exercise the checks that refuse operations outside the permitted sequence or authority.", [
      evidence("Guard denial recorded during a verified run", "guard-denial")
    ]),
  iq("oq-approval", "OQ — Approval gates", "21 CFR § 11.10(g); EU GMP Annex 11 § 12",
    "Exercise an operation that pauses for a decision by a person with the required authority.", [
      evidence("Recorded gate request and answer tied to the same agent turn", "approval"),
      manual("Independent check of the decision maker’s authority and approval record")
    ]),
  iq("oq-signing", "OQ — Record signatures", "21 CFR § 11.10(e), §§ 11.50, 11.70; EU GMP Annex 11 §§ 9, 14",
    "Show a record's technical signature and document any separate electronic-signature workflow.", [
      evidence("Recomputed signature and binding for an AMC run record", "run-signing"),
      manual("Electronic-signature workflow and test records for the intended use")
    ]),
  iq("oq-tamper", "OQ — Change detection", "21 CFR § 11.10(a), (e); EU GMP Annex 11 §§ 4, 9",
    "Exercise detection of an altered in-memory record when building the package.", [
      evidence("Build-time self-check that an altered record is refused", "tamper-test")
    ]),
  iq("pq-workload", "PQ — Intended workload", "21 CFR § 11.10(a); EU GMP Annex 11 § 4",
    "Measure the agent's performance over time on representative workloads.", [
      { ...evidence("Completed workload exercises across distinct measured runs", "workload-history"), minDistinct: 2 },
      manual("Intended workload, test population, operating conditions and acceptance criteria")
    ]),
  iq("pq-monitoring", "PQ — Drift and incidents", "EU GMP Annex 11 §§ 11, 13",
    "Review changes in measured performance and how incidents are investigated.", [
      evidence("Recorded drift observation", "drift"), evidence("Recorded incident", "incident"),
      manual("Periodic performance and incident review by the organisation")
    ])
];

const sr = controlFor("SR_11_7");
const modelRisk: readonly ValidationControlSpec[] = [
  sr("sr-model-inventory", "Model inventory", "SR 11-7 · Model inventory",
    "Link the model and agent configuration to the organisation's model register.", [
      evidence("Signed configuration identifying the model route", "model-inventory"),
      manual("Model register entry with owner, status, materiality and inventory identifier")
    ]),
  sr("sr-intended-use", "Intended use and limits", "SR 11-7 · Intended use and limits",
    "Document the business purpose, users, operating conditions and limitations.", [
      manual("Intended use, acceptable inputs and outputs, restrictions and known limitations")
    ]),
  sr("sr-development", "Development evidence", "SR 11-7 · Development evidence",
    "Keep the record of how the model was developed, configured and tested.", [
      evidence("Harness configuration recorded for the agent", "harness-history"),
      evidence("Measured suite and criterion outcomes", "suite-criterion"),
      manual("Development choices, alternatives, assumptions and data assessment")
    ]),
  sr("sr-independent-review", "Independent review", "SR 11-7 · Independent review",
    "Document an independent challenge of design, use and observed outcomes.", [
      manual("Independent reviewer, scope, challenge methods, results, and open findings")
    ]),
  sr("sr-monitoring", "Ongoing monitoring", "SR 11-7 · Ongoing monitoring",
    "Track outcomes, drift and issues after deployment against review thresholds.", [
      { ...evidence("Measured workload outcomes over time", "workload-history"), minDistinct: 2 },
      evidence("Recorded drift observation", "drift"), evidence("Recorded incident", "incident"),
      manual("Monitoring frequency, thresholds, assigned owners and decisions")
    ]),
  sr("sr-change-history", "Change history", "SR 11-7 · Change history",
    "Record model and configuration changes and link them to observed harness fingerprints.", [
      { ...evidence("Distinct historical harness fingerprints", "harness-history"), minDistinct: 2 },
      manual("Change log with reasons, decision makers and effective dates")
    ])
];

const eu = controlFor("EU_AI_ACT");
const technicalDocumentation: readonly ValidationControlSpec[] = [
  eu("annex-iv-1", "General description", "Annex IV, point 1",
    "Describe the system's purpose, versions, components, interfaces and instructions for use.", [
      evidence("Recorded harness configuration", "harness-history"),
      evidence("Declared model route from signed configuration", "model-inventory"),
      provider("Provider identity, intended purpose, system description, operating environment and instructions for use")
    ]),
  eu("annex-iv-2", "System elements and development", "Annex IV, point 2",
    "Describe how the system was built and tested, including design choices, data, oversight and security measures.", [
      evidence("Recorded harness configuration", "harness-history"),
      evidence("Measured suite and criterion outcomes", "suite-criterion"),
      provider("Development methods, design assumptions, architecture, data, oversight, test protocols and security measures")
    ]),
  eu("annex-iv-3", "Monitoring, functioning and control", "Annex IV, point 3",
    "Describe system capabilities and limitations, risks, required inputs and human oversight measures.", [
      evidence("Verified runtime records for the subject", "session-chain"),
      evidence("Recorded guard denial or approval gate decision", "guard-denial", "approval"),
      provider("Capabilities, limitations, input specifications, expected accuracy, foreseeable outcomes and oversight instructions")
    ]),
  eu("annex-iv-4", "Performance metrics", "Annex IV, point 4",
    "Explain why the performance metrics fit the intended use.", [
      evidence("Measured suite and criterion outcomes", "suite-criterion"),
      evidence("Signed diagnostic with verified evidence", "diagnostic"),
      provider("Metric definitions, population coverage, thresholds and rationale for choosing them")
    ]),
  eu("annex-iv-5", "Risk management system", "Annex IV, point 5",
    "Describe how the organisation identifies, evaluates, controls and reviews risk under Article 9.", [
      evidence("Signed configuration files", "signed-config"),
      evidence("Recorded drift observation or incident", "drift", "incident"),
      provider("Risk management plan, risk analysis, mitigations, outstanding risks and review decisions")
    ]),
  eu("annex-iv-6", "Changes through the lifecycle", "Annex IV, point 6",
    "Describe relevant changes over the system's lifetime.", [
      { ...evidence("Distinct historical harness fingerprints", "harness-history"), minDistinct: 2 },
      provider("Lifecycle change history, reasons for changes, their impact and effective dates")
    ]),
  eu("annex-iv-7", "Standards and other technical specifications", "Annex IV, point 7",
    "List the standards and common specifications applied and describe other solutions used.", [
      provider("Applicable standards, portions used and descriptions of any other solutions")
    ]),
  eu("annex-iv-8", "EU declaration of conformity", "Annex IV, point 8",
    "Include the provider's declaration identified by Article 47.", [
      provider("Copy of the provider's EU declaration of conformity")
    ]),
  eu("annex-iv-9", "Post-market monitoring", "Annex IV, point 9",
    "Describe how performance is evaluated after market placement under Article 72.", [
      evidence("Recorded drift observation or incident", "drift", "incident"),
      provider("Post-market monitoring plan, data collection, analysis, reporting and follow-up procedures")
    ])
];

const catalogues: Record<ValidationType, readonly ValidationControlSpec[]> = {
  "iq-oq-pq": installationOperationPerformance,
  "sr-11-7": modelRisk,
  "annex-iv": technicalDocumentation
};

/** HP-41: controls that ask for the model register also ask for provider records, in packages that carry them. */
const providerRecordControls = new Set(["sr-model-inventory", "annex-iv-1"]);
const providerRecord = evidence("Provider record for each provider that served requests", "provider-record");

export function getValidationCatalogue(type: ValidationType, providerRecords = false): readonly ValidationControlSpec[] {
  if (!providerRecords) return catalogues[type];
  return catalogues[type].map(spec => providerRecordControls.has(spec.mapping.id)
    ? { ...spec, requirements: [...spec.requirements, providerRecord] } : spec);
}
