/**
 * HP-35: what `amc harness show | diff | verify` print. A session's record is used only after the session's rows verify
 * (chains and signatures, as `amc agent-loop verify` checks them without a trust anchor); a session that does not
 * verify is reported as such and its record is never shown as trusted. Output names components and digests, never a
 * value that could carry a secret.
 */
import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { runErasureRefusal, runErasureStatusName, verifyAgentRun } from "../agent/runReport.js";
import { HEAD_ANCHOR_IDENTITY_CHANGED_NOTE, HEAD_ANCHOR_REANCHOR_NOTE } from "../session/ledgerHeadAnchor.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { closedKeysAdvice, closedRecordWords } from "../session/startRefusal.js";
import { KEYS_CLOSED_FINDING } from "../ledger/sessionVerification.js";
import { boundedFile } from "../standard/externalEvidenceFiles.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { openLedger } from "../ledger/ledger.js";
import { nativeMcpPinLabel } from "../mcp/nativeMcpReviewPin.js";
import { buildHarnessRecord, diffHarnessRecords, harnessDigest, harnessRecordSchema, workspaceHarnessDigest, type HarnessDiff, type HarnessRecord, type WorkspaceHarness } from "./harnessRecord.js";
import { harnessRowsOf, type HarnessRow } from "./harnessRows.js";
import { readWorkspaceHarness, type HarnessSources, type WorkspaceHarnessContext } from "./harnessWorkspace.js";
import { ruleCoverageHarnessLine, safeRuleCoverage, type RuleCoverage } from "../rules/ruleCoverage.js";

/** Plain names for the components, in the order `show` lists them. */
const COMPONENT_LABELS: Readonly<Record<string, string>> = {
  agentId: "agent", amcVersion: "AMC version", folderTrust: "folder trust", instructionFiles: "instruction files", hooks: "hooks",
  skills: "skills", toolsConfig: "tools policy", actionPolicy: "action policy", approvalPolicy: "approval policy", budgets: "budgets",
  compiledPolicy: "compiled policy", managedFloor: "organisation floor", mcpServers: "MCP servers", subagents: "sub-agent definitions",
  agentResources: "agent files", sandbox: "shell sandbox", planMode: "plan mode", approvalMode: "approval mode", approvalGate: "approval gate (--approve-tools)",
  runLimits: "stop limits (--stop)", turnGuards: "turn guards", verifyOnStop: "checks when the agent stops", validation: "validation checks", retries: "model request retries",
  delegation: "delegation bounds", shell: "shell decision", toolMode: "tool dispatch mode", tools: "tools mode", toolFilter: "skill tool filter", subagent: "sub-agent definition", model: "model", fallbackRoutes: "fallback routes",
  providerParams: "provider settings (effort, thinking, max tokens)", loopSettings: "loop settings (steps, compaction)",
  systemPrompt: "system prompt", offeredTools: "tools offered to the model", composition: "composition (approval mode and plugins)"
};
const label = (name: string): string => COMPONENT_LABELS[name] ?? name;
const names = (list: readonly string[]): string => list.map(label).join(", ");

/** A refusal in words; exitCode 3 is a check that could not be made (not evaluated), never a pass. */
export class HarnessCliError extends Error {
  constructor(message: string, readonly exitCode: 1 | 3 = 1) { super(message); }
}

export interface ShownHarness {
  readonly workspaceDigest: string;
  readonly record: HarnessRecord;
  readonly context: WorkspaceHarnessContext;
  readonly mcpReviewedBeforePinning?: readonly string[];
  /** HL-01: the counts of commands and hosts read from the instruction files, shown beside the record, never in it (no digest covers it). Only `amc harness show` adds it. */
  readonly ruleTargets?: Pick<RuleCoverage, "status" | "notAssessedReason" | "summary"> | { readonly error: string };
}

/** The shown record with the counts of commands and hosts read from the workspace's instruction files beside it (HL-01). */
export function withRuleCoverage(shown: ShownHarness, workspace: string): ShownHarness {
  const coverage = safeRuleCoverage(workspace);
  return { ...shown, ruleTargets: "error" in coverage ? coverage
    : { status: coverage.status, ...(coverage.notAssessedReason === undefined ? {} : { notAssessedReason: coverage.notAssessedReason }), summary: coverage.summary } };
}

/** The record for this workspace and agent as a session composed now would see it; the run part is fixed only when a session starts. */
export function showHarness(workspace: string, agentId: string, sources: HarnessSources = {}): ShownHarness {
  const { workspace: parts, context, mcpReviewedBeforePinning } = readWorkspaceHarness(workspace, agentId, sources);
  const record = buildHarnessRecord({ agentId, workspace: parts, run: null });
  return { workspaceDigest: workspaceHarnessDigest(record), record, context, ...(mcpReviewedBeforePinning && { mcpReviewedBeforePinning }) };
}

function summary(value: unknown): string {
  if (value === null) return "none";
  if (typeof value === "string") return /^[0-9a-f]{64}$/.test(value) ? value.slice(0, 16) : value;
  if (Array.isArray(value)) return value.length === 0 ? "none" : `${value.length}: ${value.map(item => (item as { name?: string; path?: string; id?: string }).name
    ?? (item as { path?: string }).path ?? (item as { id?: string }).id ?? "?").join(", ")}`;
  const object = value as Record<string, unknown>;
  if ("unreadable" in object) return `could not be read (${String(object.unreadable)})`;
  if ("active" in object) return object.active === true ? `active (trust mark ${String(object.trustMark).slice(0, 16)})` : `not active (${String(object.status)})`;
  if ("trusted" in object) return object.trusted === true ? "trusted" : "not trusted";
  if ("capped" in object) { const capped = object.capped as { files: number; bytes: number }; return `too many to fingerprint (${capped.files} files, ${capped.bytes} bytes)`; }
  if ("state" in object) return object.state === "active" ? `${String(object.policyId)} (rules ${String(object.rulesSha256).slice(0, 16)})` : String(object.state);
  if ("signed" in object) return object.sha256 === null ? "none" : `${String(object.sha256).slice(0, 16)}${object.signed === true ? " (signed)" : " (signature does not verify)"}`;
  if ("planDigest" in object) return `${String(object.planDigest).slice(0, 16)}`;
  return Object.values(object).map(String).join(" ");
}

export function renderShownHarness(shown: ShownHarness): string[] {
  return [`Harness of agent ${shown.record.agentId} in this workspace, as a session started now would see it.`,
    `Workspace part digest: ${shown.workspaceDigest}`,
    ...Object.entries(shown.record.workspace).map(([name, value]) => `  ${label(name).padEnd(24)} ${name === "mcpServers" ? mcpSummary(shown.record.workspace.mcpServers, shown.mcpReviewedBeforePinning) : summary(value)}`),
    ...(shown.ruleTargets === undefined ? [] : [`  ${"rule targets".padEnd(24)} ${ruleCoverageHarnessLine(shown.ruleTargets)}`]),
    "The model, prompt, tools offered and run settings are fixed when a session starts, so the full harness digest is in",
    "that session's record: see amc session show <id> or amc harness verify <id>."];
}

function mcpSummary(value: WorkspaceHarness["mcpServers"], reviewedBeforePinning?: readonly string[]): string {
  if (!Array.isArray(value) || value.length === 0) return summary(value);
  return `${value.length}: ${value.map(({ scope, id, pinState }) => {
    const name = `${scope}:${id}`;
    const state = pinState ?? (reviewedBeforePinning?.includes(name) ? "reviewed-before-pinning" : undefined);
    return state === undefined ? name : `${name} (${nativeMcpPinLabel(state)})`;
  }).join(", ")}`;
}

export interface ResolvedRecord { readonly label: string; readonly record: HarnessRecord; readonly digest: string; readonly rows: number;
  readonly inputs: HarnessRow["inputs"] }

/** A session's last harness record, after its rows verify. */
async function sessionRecord(workspace: string, sessionId: string): Promise<ResolvedRecord> {
  const events = readNativeSessionEvents(workspace, sessionId);
  if (events.length === 0) throw new HarnessCliError(`No session ${sessionId} in this workspace.`);
  // The erasure lookup agent-loop verify uses. This command cannot accept an erasure, so one stops here with its status.
  const report = await verifyAgentRun(workspace, sessionId, loadTrustContext(), { reportSubjectErasures: true });
  const erasure = runErasureRefusal(report);
  if (erasure !== undefined) {
    throw new HarnessCliError(`Session ${sessionId} reads as ${runErasureStatusName(report)}, not verified: ${erasure} Its harness record is not used. Check it with: amc agent-loop verify ${sessionId}`);
  }
  if (!report.integrityOk) {
    if (!report.unsignedRowIds.length && !report.sessionChainErrors.length && report.ledgerErrors.length) {
      const failed = new Set(report.ledgerErrors.filter(line => line !== KEYS_CLOSED_FINDING));
      if (!failed.size) throw new HarnessCliError(closedKeysAdvice(), 3);
      // The verifier checks the whole ledger. A different session can have a file that does not match.
      if ([...failed].every(line => /^Event \S+ payload authentication failed$/.test(line))) {
        const ledger = openLedger(workspace, { readonly: true });
        try {
          const rows = ledger.getAllEvents().filter(event => failed.has(`Event ${event.id} payload authentication failed`));
          const closed = rows.length === failed.size && closedRecordWords(workspace, rows);
          if (closed) throw new HarnessCliError(closed, 3);
        } finally { ledger.close(); }
      }
    }
    throw new HarnessCliError(`Session ${sessionId} does not verify, so its harness record is not used. Check it with: amc agent-loop verify ${sessionId}`);
  }
  if (report.payloadsNotEvaluated?.length) {
    throw new HarnessCliError(`Session ${sessionId} is not evaluated, so not verified: ${report.payloadsNotEvaluated.length} payload(s) could not be read (the vault holding their key is locked). Its harness record is not used. Unlock the vault and check it with: amc agent-loop verify ${sessionId}`, 3);
  }
  if (report.headAnchor?.status === "identity-changed" || report.headAnchor?.status === "reanchor-needed") {
    const note = report.headAnchor.status === "identity-changed" ? HEAD_ANCHOR_IDENTITY_CHANGED_NOTE : HEAD_ANCHOR_REANCHOR_NOTE;
    throw new HarnessCliError(`Session ${sessionId} is not verified: ${note} Its harness record is not used.`);
  }
  const rows = harnessRowsOf(events);
  const last = rows.at(-1);
  if (last === undefined) throw new HarnessCliError(`Session ${sessionId} has no harness record (it started before harness records were kept).`);
  if (last.record === null || last.problem !== null) throw new HarnessCliError(`The harness record of session ${sessionId} could not be read (${last.problem ?? "unknown"}).`);
  return { label: `session ${sessionId}`, record: last.record, digest: harnessDigest(last.record), rows: rows.length, inputs: last.inputs };
}

function fileRecord(path: string): ResolvedRecord {
  let value: unknown;
  // L1: a fixed message: a parser's error would quote the start of the file, which may be a secret.
  try { value = JSON.parse(boundedFile(path, 8 * 1024 * 1024).toString("utf8")); }
  catch { throw new HarnessCliError(`${path} is not a JSON file this command can read.`); }
  const candidate = value !== null && typeof value === "object" && "record" in value ? (value as { record: unknown }).record : value;
  const parsed = harnessRecordSchema.safeParse(candidate);
  if (!parsed.success) throw new HarnessCliError(`${path} is not a harness record (amc harness show --json writes one).`);
  return { label: `file ${path}`, record: parsed.data, digest: harnessDigest(parsed.data), rows: 1, inputs: null };
}

/** The newest session in the workspace ledger that recorded this harness digest, or null. */
function sessionWithHarness(workspace: string, digest: string): string | null {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.getAllEvents().filter(row => row.event_type === "audit" && row.meta_json.includes(digest));
    return rows.reverse().find(row => harnessRowsOf([row]).some(one => one.problem === null && one.record !== null && harnessDigest(one.record) === digest))?.session_id ?? null;
  } finally {
    ledger.close();
  }
}

/** L4: a file only in a path form (`./x`, absolute, or with an extension) or with --file; never shadowing a session or digest. */
export const pathForm = (ref: string): boolean => ref.startsWith("./") || ref.startsWith("../") || isAbsolute(ref) || extname(ref) !== "";

/** A session id or a harness digest some session in this workspace recorded first; a file only in a path form or with `file`. */
export async function resolveHarnessRef(workspace: string, ref: string, opts: { file?: boolean } = {}): Promise<ResolvedRecord> {
  if (opts.file === true || (!/^[0-9a-f]{64}$/.test(ref) && pathForm(ref))) {
    const path = resolve(workspace, ref);
    if (!existsSync(path) || !statSync(path).isFile()) throw new HarnessCliError(`${ref} is not a file.`);
    return fileRecord(path);
  }
  if (/^[0-9a-f]{64}$/.test(ref)) {
    const sessionId = sessionWithHarness(workspace, ref);
    if (sessionId === null) throw new HarnessCliError(`No session in this workspace recorded harness ${ref}.`);
    const found = await sessionRecord(workspace, sessionId);
    // Recomputed, never the row's stored claim; no fallback to another record of the session.
    const match = harnessRowsOf(readNativeSessionEvents(workspace, sessionId))
      .find(row => row.problem === null && row.record !== null && harnessDigest(row.record) === ref)?.record;
    if (match === undefined || match === null) throw new HarnessCliError(`No verified record in session ${sessionId} recomputes to harness ${ref}.`);
    return { ...found, label: `harness ${ref.slice(0, 16)} (session ${sessionId})`, record: match, digest: harnessDigest(match) };
  }
  return sessionRecord(workspace, ref);
}

export function renderDiff(a: ResolvedRecord, b: ResolvedRecord, diff: HarnessDiff): string[] {
  const lines = [`A: ${a.label}, harness ${a.digest}`, `B: ${b.label}, harness ${b.digest}`];
  if (diff.same) return [...lines, "Same harness: every component matches."];
  lines.push(diff.changed.length === 0 ? "Changed: nothing that both records name." : `Changed: ${names(diff.changed)}.`);
  if (diff.notCompared.length > 0) lines.push(`Not compared (one side has no session part): ${names(diff.notCompared)}.`);
  return lines;
}

export interface HarnessVerification { readonly sessionId: string; readonly digest: string; readonly matches: boolean; readonly changed: readonly string[]; readonly notRecomputed: readonly string[] }

/** Recompute the workspace part now and compare it with the session's record. */
export async function verifyHarness(workspace: string, sessionId: string): Promise<HarnessVerification> {
  const recorded = await sessionRecord(workspace, sessionId);
  // M6: read with the roots and home the session's record was read with, not this command's defaults.
  const inputs = recorded.inputs;
  const now = showHarness(workspace, recorded.record.agentId, { ...(inputs === null ? {} : { skillRoots: inputs.skillRoots }),
    ...(inputs?.amcHome == null ? {} : { amcHome: inputs.amcHome }) }).record;
  const diff = diffHarnessRecords(recorded.record, now);
  return { sessionId, digest: recorded.digest, matches: diff.changed.length === 0, changed: diff.changed, notRecomputed: diff.notCompared };
}

export function renderVerification(result: HarnessVerification): string[] {
  return [`Session ${result.sessionId}: harness ${result.digest}`,
    result.matches ? "The workspace part still matches this workspace now." : `No longer matches this workspace: ${names(result.changed)}.`,
    `Not recomputed (fixed when a session starts): ${names(result.notRecomputed)}.`];
}
