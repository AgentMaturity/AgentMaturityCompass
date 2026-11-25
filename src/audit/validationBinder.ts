import type { ValidationControlEvidence, ValidationReference, ValidationUnverifiable } from "../compliance/validationControlEvidence.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { validationEvidenceKeySchema } from "../compliance/validationEvidenceKeys.js";
import type { InstallationRecord } from "../compliance/validationInstallation.js";
import type { ProviderSection } from "../compliance/validationProviders.js";
import type { z } from "zod";

const escaped = (value: string) => escapeTerminalControls(value)
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const anchorAttributionLabels = {
  "issuer-statement": "Issuer’s statement",
  "recorded-trust-list-entry": "Recorded signed trust-list entry"
};

function list(items: readonly string[]): string {
  return items.length ? `<ul>${items.map(item => `<li>${escaped(item)}</li>`).join("")}</ul>` : "";
}

function referenceText(ref: ValidationReference): string {
  const facts = Object.keys(ref.facts).sort().map(key => `${key}=${ref.facts[key] ?? "not evidenced"}`);
  return [ref.kind, ref.id, ref.digestSha256, ref.ts === null ? "time not evidenced" : new Date(ref.ts).toISOString(),
    ref.outcome, ...facts].join(" · ");
}

function unverifiableText(ref: ValidationUnverifiable): string {
  return `Unverifiable · ${ref.kind} · ${ref.id} · ${ref.reason} · ${ref.digestSha256 ?? "digest unavailable"}`;
}

function controlHtml(control: ValidationControlEvidence): string {
  const { controlId, title, section, wordingToCheck, state, references, unmet, unverifiable, applicability } = control;
  const note = wordingToCheck ? "<p>Wording to be checked against the source.</p>" : "";
  return `<section><h2>${escaped(title)}</h2><p>${escaped(controlId)} · ${escaped(section)}</p>
<p data-state="${escaped(state)}"><strong>${escaped(state)}</strong></p>${note}
${list(unmet.map(item => `Not evidenced · ${item}`))}${list(references.map(referenceText))}
${list(unverifiable.map(unverifiableText))}
${applicability ? list([`Recorded by ${applicability.username} (${applicability.userId}) at ${new Date(applicability.recordedAt).toISOString()} · ${applicability.reason}`]) : ""}
</section>`;
}

const installationOutcomes = { "bound": "Bound to a verified signed release", "not-qualified": "Not a qualified installation",
  "failed": "Release verification failed" };

/** HP-41. Renders nothing for a package without the section, so earlier binders keep their bytes. */
function installationHtml(installation: InstallationRecord | undefined): string {
  if (installation === undefined) return "";
  const { running, release } = installation;
  const facts = [
    `Running build · AMC ${running.version} · Node ${running.node} · ${running.platform} ${running.arch} · module ABI ${running.moduleAbi}`,
    `Installed package tree · ${running.installedTreeSha256 ?? "not computed"} · ${running.installedFiles ?? "unknown"} files`,
    `Native modules · ${running.nativeModules}`,
    ...(release === null ? ["Release · none supplied"] : [
      `Release bundle · ${release.bundleSha256} · manifest ${release.manifestSha256 ?? "unreadable"}`,
      `Release · ${release.version ?? "unknown"} · commit ${release.commit ?? "unknown"}${release.dirty ? " (dirty)" : ""} · tag ${release.tag ?? "none"}`,
      `SBOM ${release.sbomSha256 ?? "unknown"} · npm package ${release.npmTgzSha256 ?? "unknown"}`,
      `Release key ${release.signerKeyId ?? "unknown"} · ${release.admission}${release.admissionSource ? ` (${release.admissionSource})` : ""}`,
      `Comparison · ${release.releaseFiles ?? "unknown"} release files · ${release.changed} changed · ${release.missing} missing · ${release.extra} extra`,
      ...release.integrityErrors.map(error => `Verification error · ${error}`),
      ...release.differingPaths.map(path => `Differs · ${path}`)
    ])
  ];
  return `<section><h2>Installation</h2><p data-state="${escaped(installation.outcome)}"><strong>${escaped(installationOutcomes[installation.outcome])}</strong></p>
<p>${escaped(installation.statement)}</p>${list(facts)}</section>`;
}

function providersHtml(providers: ProviderSection | undefined): string {
  if (providers === undefined) return "";
  const { processors, residency } = providers.registers;
  const records = providers.records.map(record => {
    const observed = record.observed.routes.map(route => `${route.model} · ${route.endpointOrigin ?? "endpoint not recorded"} · route ${route.routeConfigDigest ?? "not recorded"} · ${route.completedRequests} completed requests · ${new Date(route.firstTs).toISOString()} to ${new Date(route.lastTs).toISOString()} · rows ${route.firstRequest.rowId} to ${route.lastRequest.rowId}`);
    const declared = [
      ...record.declared.routes.map(route => `Route · ${route.model} · ${route.configPath} · ${route.configSha256}`),
      ...record.declared.processors.map(row => `Processor · ${row.endpointOrigin} · ${row.processorId} · ${row.legalName} · review date ${row.reviewDate} · ${row.contracts.map(contract => `${contract.kind} ${contract.reference} from ${contract.effective} to ${contract.expires ?? "open"}`).join("; ")}`),
      ...record.declared.residency.map(row => `Residency · ${row.endpointOrigin} · ${row.destinationId} · ${row.jurisdiction ?? "jurisdiction not declared"} ${row.region ?? "region not declared"}${row.transferBasis ? ` · transfer basis ${row.transferBasis.kind} ${row.transferBasis.reference} reviewed by ${row.transferBasis.reviewedBy}` : ""}`)
    ];
    return `<h3>${escaped(record.providerId)}</h3><p>Observed in signed session evidence</p>${list(observed.length ? observed : ["No completed requests in the window"])}
<p>Declared by the workspace</p>${list(declared.length ? declared : ["Nothing declared"])}${list(record.gaps.map(gap => `Gap · ${gap}`))}`;
  });
  return `<section><h2>Model providers</h2>${list([
    `Processor register · ${processors.path} · ${processors.state} · ${processors.digestSha256 ?? "no digest"} · declared by the workspace`,
    `Residency register · ${residency.path} · ${residency.state} · ${residency.digestSha256 ?? "no digest"} · declared by the workspace`,
    ...(providers.unattributedResponses ? [`Gap · ${providers.unattributedResponses} completed responses could not be tied to a signed request header`] : []),
    ...(providers.unverifiedSessions ? [`Gap · ${providers.unverifiedSessions} sessions in the window did not verify; providers they used may be missing`] : [])
  ])}${records.join("\n") ||"<p>No model provider was declared or served requests in the window.</p>"}</section>`;
}

export function renderValidationBinder(input: {
  type: string;
  agentId: string;
  generatedAt: number;
  since: number;
  notice: string;
  packageDigestSha256: string;
  evidenceKeys: readonly z.infer<typeof validationEvidenceKeySchema>[];
  controls: readonly ValidationControlEvidence[];
  context: readonly ValidationReference[];
  unverifiable: readonly ValidationUnverifiable[];
  installation?: InstallationRecord;
  providers?: ProviderSection;
}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Evidence package</title><style>
body{font:16px/1.55 system-ui,sans-serif;margin:2rem auto;max-width:66rem;padding:0 1rem;color:#202124;overflow-wrap:anywhere}
section{border-top:1px solid #777;padding:.75rem 0}h1,h2{line-height:1.2}h2{font-size:1.25rem}
@media print{body{margin:0;padding:0;font-size:10pt}h1,h2{break-after:avoid}li{break-inside:avoid}}
</style></head><body><main>
<h1>Evidence package</h1><p>${escaped(input.type)} · ${escaped(input.agentId)}</p>
<p>Window ${new Date(input.since).toISOString()} to ${new Date(input.generatedAt).toISOString()}</p>
<p>${escaped(input.notice)}</p>
<p>Self-issued by the assessed workspace’s own auditor key.</p>
<p>Package content digest ${escaped(input.packageDigestSha256)}</p>
<section><h2>Evidence keys</h2>${list(input.evidenceKeys.map(key => [
  key.purpose, key.fingerprint ?? "fingerprint unavailable", key.anchor,
  key.anchorAttribution && anchorAttributionLabels[key.anchorAttribution], key.trustListCheck, key.trustListId, key.refusal
].filter(Boolean).join(" · ")))}</section>${installationHtml(input.installation)}${providersHtml(input.providers)}
${input.controls.map(controlHtml).join("\n")}
${input.context.length ? `<section><h2>Recorded context</h2>${list(input.context.map(referenceText))}</section>` : ""}
${input.unverifiable.length ? `<section><h2>Evidence that could not be checked</h2>${list(input.unverifiable.map(unverifiableText))}</section>` : ""}
</main></body></html>\n`;
}
