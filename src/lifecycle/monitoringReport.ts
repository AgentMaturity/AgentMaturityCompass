import { relative, resolve, sep } from "node:path";
import { z } from "zod";
import { nativeUpdateGrantGap } from "../approvals/nativeUpdateGrant.js";
import { SIGNING_ALGORITHMS } from "../keys/algorithmPolicy.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { signSerializedPayloadWithAuditorAsync } from "../org/orgSigner.js";
import { readContained } from "../utils/containedFs.js";
import { assertNoDuplicateJsonKeys, canonicalize, isCanonicalSignatureBase64 } from "../utils/json.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { monitoringApprovals, monitoringIncidents } from "./monitoringActivity.js";
import { readMonitoringEvidence, type MonitoringGap, type MonitoringScope } from "./monitoringEvidence.js";
import { projectMonitoringEvidence } from "./monitoringProjection.js";

const SCHEMA = "amc.post-market-monitoring/v1";
const REPORT_LIMIT = 64 * 1024 * 1024;
const DAY = 86_400_000;
const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);
const id = z.string().min(1).max(1024);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const versionDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const period = z.object({ since: timestamp, until: timestamp }).strict();
const approvalKind = z.enum(["requested", "granted", "refused", "expired"]);
const event = z.object({ eventId: id, ts: timestamp });

const bodySchema = z.object({
  schema: z.literal(SCHEMA), agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/), period, createdAt: timestamp,
  trust: z.object({ anchored: z.boolean(), monitorFingerprint: sha256.nullable() }).strict(),
  versions: z.array(z.object({ versionDigest, sessions: count, approvals: z.array(z.object({ approvalId: id, approvedAt: timestamp }).strict()) }).strict()),
  sessions: z.object({ ran: count, verified: count, records: z.array(z.object({ sessionId: id, startedAt: timestamp, ran: z.boolean(), kind: id, versionDigest: versionDigest.nullable() }).strict()) }).strict(),
  denials: z.array(z.object({ guard: id, actionClass: id, count }).strict()),
  approvals: z.object({ requested: count, granted: count, refused: count, expired: count,
    records: z.array(z.object({ approvalId: id, ts: timestamp, kind: approvalKind }).strict()) }).strict(),
  incidents: z.array(z.object({ incidentId: id, triggerId: id, title: z.string(), state: id, severity: id, openedAt: timestamp,
    resolvedAt: timestamp.nullable() }).strict()),
  killSwitches: z.array(z.object({ killId: id, incidentId: id.nullable(), mode: id, scope: id, activatedAt: timestamp,
    releasedAt: timestamp.nullable(), eventId: id, releaseEventId: id.nullable() }).strict()),
  suites: z.array(event.extend({ suiteId: id, runId: id, resultsSha256: sha256, versionDigest: versionDigest.nullable(),
    attempts: count, passes: count, errors: count, failures: count }).strict()),
  driftChecks: z.array(event.extend({ outcome: id, ruleId: id.nullable(), incidentId: id.nullable(), currentRunId: id.nullable() }).strict()),
  budgetRefusals: z.array(event.extend({ source: id }).strict()),
  // HP-42, optional so reports signed before it still verify.
  canary: z.object({
    changes: z.array(event.extend({ planId: id, change: id, status: id, automatic: z.boolean(), candidateVersionDigest: versionDigest,
      actor: id, reason: z.string().max(1000).nullable() }).strict()),
    driftReports: z.array(event.extend({ mode: id, planId: id.nullable(), reportSha256: sha256, tripped: z.string().max(4096) }).strict())
  }).strict().optional(),
  gaps: z.object({ unverified: z.array(z.object({ evidenceKind: z.enum(["approval", "audit", "drift", "incident", "ledger", "session"]), id: id.nullable(), reason: id }).strict()),
    noData: z.array(period), limitations: z.array(id) }).strict()
}).strict();

const keySchema = z.object({ alg: z.enum(SIGNING_ALGORITHMS), fingerprint: sha256,
  pubkeyB64: z.string().min(1).max(4096).refine(value => Buffer.from(value, "base64").toString("base64") === value) }).strict();
const signatureSchema = z.object({ digestSha256: sha256, signature: z.string().refine(isCanonicalSignatureBase64), key: keySchema }).strict();
const signedSchema = z.object({ report: bodySchema, signature: signatureSchema }).strict();
type SignedMonitoringReport = z.infer<typeof signedSchema>;

function missingPeriods(scope: MonitoringScope, seen: readonly number[]) {
  const days = [...new Set(seen.filter(ts => ts >= scope.since && ts < scope.until).map(ts => Math.floor(ts / DAY) * DAY))].sort((a, b) => a - b);
  let cursor = scope.since;
  const missing = [];
  for (const day of days) {
    if (cursor < day) missing.push({ since: cursor, until: day });
    cursor = day + DAY;
  }
  if (cursor < scope.until) missing.push({ since: cursor, until: scope.until });
  return missing;
}

/** A report counts only independently checked receipts and rows from the accepted verification snapshot. */
export async function createMonitoringReport(input: MonitoringScope): Promise<SignedMonitoringReport> {
  const report = await buildMonitoringReport(input);
  const canonical = canonicalize(report);
  if (Buffer.byteLength(canonical) > REPORT_LIMIT - 16_384) throw new Error("Monitoring report exceeds the 64 MiB limit. Use a shorter period.");
  const signed = await signSerializedPayloadWithAuditorAsync(resolve(input.workspace), canonical);
  if (signed.envelope === undefined) throw new Error("The report signing key was not returned.");
  const { alg, fingerprint, pubkeyB64 } = signed.envelope;
  return { report, signature: signatureSchema.parse({ digestSha256: signed.digestSha256, signature: signed.signature, key: { alg, fingerprint, pubkeyB64 } }) };
}

/** The report body exactly as createMonitoringReport signs it, unsigned and written nowhere (the console reads it). */
export async function buildMonitoringReport(input: MonitoringScope): Promise<SignedMonitoringReport["report"]> {
  const scope = { ...input, workspace: resolve(input.workspace) };
  if (!bodySchema.shape.agentId.safeParse(scope.agentId).success || !period.safeParse({ since: scope.since, until: scope.until }).success || scope.since >= scope.until) {
    throw new Error("Supply a valid agent id and a start time before the end time.");
  }
  const gaps: MonitoringGap[] = [], createdAt = Date.now();
  const evidence = await readMonitoringEvidence(scope, gaps);
  const { seenAt, ...activity } = projectMonitoringEvidence(scope, evidence, gaps);
  const records = monitoringApprovals(scope, gaps, [...evidence.operations, ...evidence.verified.flatMap(session => session.rows)]);
  const grantGap = nativeUpdateGrantGap(scope.workspace, scope.agentId);
  if (grantGap !== null) gaps.push({ evidenceKind: "approval", id: null, reason: grantGap });
  const approvals = { requested: 0, granted: 0, refused: 0, expired: 0, records };
  for (const row of records) { approvals[row.kind]++; seenAt.push(row.ts); }
  const incidents = evidence.trustRoot === null ? [] : monitoringIncidents(scope, gaps);
  seenAt.push(...incidents.map(row => row.openedAt));
  const limitations = [
    "No data means this report saw no verified records on those UTC days. It cannot tell whether any activity occurred.",
    "Drift checks without a recorded result are shown as not recorded. The drift recorder emits a regression audit only when a rule triggers.",
    "Kill switch activity without sealed evidence is not recorded in the verified totals.",
    "Approval totals use verified ledger activity. File-only decisions and expirations may have no verified outcome.",
    "A fully deleted tail of approval or incident activity can be invisible when there is no independent record of the latest entry."
  ];
  if (activity.sessions.records.some(row => row.ran && row.versionDigest === null)) limitations.push("Some sessions that ran did not record their lifecycle version digest.");
  if (activity.suites.some(row => row.versionDigest === null)) limitations.push("Some suite result digests could not be linked to a single lifecycle version.");
  return bodySchema.parse({ schema: SCHEMA, agentId: scope.agentId, period: { since: scope.since, until: scope.until }, createdAt,
    trust: { anchored: evidence.trustRoot?.anchored ?? false, monitorFingerprint: evidence.trustRoot?.monitorFingerprint ?? null },
    ...activity, approvals, incidents, gaps: { unverified: gaps, noData: missingPeriods(scope, seenAt), limitations } });
}

export function verifyMonitoringReport(workspace: string, input: unknown): boolean {
  const signed = signedSchema.safeParse(input);
  if (!signed.success) return false;
  const { report, signature } = signed.data;
  const bytes = Buffer.from(canonicalize(report)), signedTs = report.createdAt;
  // The report carries only key and signature bytes. Reuse BUNDLE key admission for local and notary histories.
  return (["VAULT", "NOTARY"] as const).some(type => verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, Buffer.from(canonicalize({
    digestSha256: signature.digestSha256, signature: signature.signature, signedTs, signer: "auditor",
    envelope: { ...signature.key, v: 1, sigB64: signature.signature, signedTs, signer: { type, attestationLevel: "SOFTWARE" } }
  }))).valid);
}

export function readMonitoringReport(workspace: string, file: string): unknown {
  const root = resolve(workspace);
  const path = relative(root, resolve(root, file)).split(sep).join("/");
  const bytes = readContained(root, path, REPORT_LIMIT);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("Monitoring report is not UTF-8.");
  const report: unknown = JSON.parse(text);
  assertNoDuplicateJsonKeys(text);
  return report;
}

function escapeHtml(value: string): string {
  return escapeTerminalControls(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const when = (ts: number): string => new Date(ts).toISOString();
function display(key: string, value: unknown): string {
  if (value === null) return "Unrecorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && /(?:At|^ts$|^since$|^until$)/.test(key)) return when(value);
  return typeof value === "object" ? canonicalize(value) : String(value);
}

function reportTable(title: string, records: readonly Record<string, unknown>[], emptyText = "No verified records in this period."): string {
  if (records.length === 0) return `<section><h2>${title}</h2><p>${emptyText}</p></section>`;
  const keys = Object.keys(records[0]!);
  const heading = (key: string) => key === "ts" ? "Time (UTC)" : key[0]!.toUpperCase() + key.slice(1).replaceAll(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`);
  const headers = keys.map(key => `<th scope="col">${escapeHtml(heading(key))}</th>`).join("");
  const rows = records.map(row => `<tr>${keys.map(key => `<td>${escapeHtml(display(key, row[key]))}</td>`).join("")}</tr>`).join("");
  return `<section><h2>${title}</h2><div class="scroll" tabindex="0" role="region" aria-label="${title}"><table><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function renderMonitoringReportHtml({ report, signature }: SignedMonitoringReport): string {
  const { sessions, versions, denials, approvals, incidents, killSwitches, suites, driftChecks, budgetRefusals, gaps, canary } = report;
  const versionRows = versions.flatMap<Record<string, unknown>>(version => version.approvals.length === 0 ?
    [{ versionDigest: version.versionDigest, sessions: version.sessions, approvalId: null, approvedAt: null }] :
    version.approvals.map(approval => ({ versionDigest: version.versionDigest, sessions: version.sessions, ...approval })));
  const sections = [reportTable("Versions in use", versionRows),
  reportTable("Verified sessions", sessions.records), reportTable("Denials by guard and class", denials), reportTable("Approvals", approvals.records),
  reportTable("Incidents opened", incidents), reportTable("Kill switch activations and releases", killSwitches), reportTable("Suite runs", suites),
  reportTable("Drift checks", driftChecks), reportTable("Budget refusals", budgetRefusals),
  ...(canary === undefined ? [] : [reportTable("Canary plans, holds, promotions and rollbacks", canary.changes),
    reportTable("Traffic drift reports", canary.driftReports)]),
  reportTable("Unverified evidence", gaps.unverified, "No unverified evidence listed."),
  reportTable("Periods with no verified data", gaps.noData, "Each day in the period has verified data.")];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Post-market monitoring report</title>
<style>body{font:1rem/1.55 system-ui,sans-serif;max-width:76rem;margin:0 auto;padding:1rem;color:#16212a;background:#fff}h1,h2{line-height:1.2}
header{border-bottom:2px solid #33566f}section{margin-block:1.5rem}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;text-align:left}
td,th{padding:.45rem .6rem;border-bottom:1px solid #cad6df}td{overflow-wrap:anywhere}th{background:#eef3f7;white-space:nowrap}code{overflow-wrap:anywhere}.scroll:focus{outline:2px solid #33566f}</style></head>
<body><header><h1>Post-market monitoring report</h1><p>Agent <strong>${escapeHtml(report.agentId)}</strong> · ${when(report.period.since)} through ${when(report.period.until)} (end excluded)</p>
<p>Verified sessions: ${sessions.verified}. Verified sessions that ran a turn: ${sessions.ran}. Approval requests: ${approvals.requested}. Granted: ${approvals.granted}. Refused: ${approvals.refused}. Expired: ${approvals.expired}.</p>
<p>This page describes what AMC recorded. Use the accompanying signed JSON to verify the report.</p></header><main>${sections.join("\n")}
<section><h2>Evidence limits</h2><ul>${gaps.limitations.map(line => `<li>${escapeHtml(line)}</li>`).join("")}<li>${report.trust.anchored ?
    "The evidence matched the configured monitor key pin." : "Evidence was checked against the workspace’s monitor key. No independent key pin was present."}</li></ul></section></main>
<footer><p>Report digest <code>${escapeHtml(signature.digestSha256)}</code></p></footer></body></html>\n`;
}
