import type { ValidationControlEvidence, ValidationReference, ValidationUnverifiable } from "../compliance/validationControlEvidence.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { validationEvidenceKeySchema } from "../compliance/validationEvidenceKeys.js";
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
].filter(Boolean).join(" · ")))}</section>
${input.controls.map(controlHtml).join("\n")}
${input.context.length ? `<section><h2>Recorded context</h2>${list(input.context.map(referenceText))}</section>` : ""}
${input.unverifiable.length ? `<section><h2>Evidence that could not be checked</h2>${list(input.unverifiable.map(unverifiableText))}</section>` : ""}
</main></body></html>\n`;
}
