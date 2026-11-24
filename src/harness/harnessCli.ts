/**
 * HP-35: what `amc harness show | diff | verify` print. A session's record is used only after the session's rows verify
 * (chains and signatures, as `amc agent-loop verify` checks them without a trust anchor); a session that does not
 * verify is reported as such and its record is never shown as trusted. Output names components and digests, never a
 * value that could carry a secret.
 */
import { existsSync, statSync } from "node:fs";
import { verifyAgentRun } from "../agent/runReport.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { boundedFile } from "../standard/externalEvidenceFiles.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { openLedger } from "../ledger/ledger.js";
import { buildHarnessRecord, diffHarnessRecords, harnessDigest, harnessRecordSchema, workspaceHarnessDigest, type HarnessDiff, type HarnessRecord } from "./harnessRecord.js";
import { harnessRowsOf } from "./harnessRows.js";
import { readWorkspaceHarness, type WorkspaceHarnessContext } from "./harnessWorkspace.js";

/** Plain names for the components, in the order `show` lists them. */
export const COMPONENT_LABELS: Readonly<Record<string, string>> = {
  agentId: "agent", amcVersion: "AMC version", folderTrust: "folder trust", instructionFiles: "instruction files", hooks: "hooks",
  skills: "skills", toolsConfig: "tools policy", actionPolicy: "action policy", approvalPolicy: "approval policy", budgets: "budgets",
  compiledPolicy: "compiled policy", managedFloor: "organisation floor", mcpServers: "MCP servers", subagents: "sub-agent definitions",
  agentResources: "agent files", sandbox: "shell sandbox", model: "model", fallbackRoutes: "fallback routes",
  providerParams: "provider settings (effort, thinking, max tokens)", loopSettings: "loop settings (steps, compaction)",
  systemPrompt: "system prompt", offeredTools: "tools offered to the model", composition: "composition (approval mode and plugins)"
};
const label = (name: string): string => COMPONENT_LABELS[name] ?? name;
const names = (list: readonly string[]): string => list.map(label).join(", ");

export class HarnessCliError extends Error {}

export interface ShownHarness { readonly workspaceDigest: string; readonly record: HarnessRecord; readonly context: WorkspaceHarnessContext }

/** The record for this workspace and agent as a session composed now would see it; the run part is fixed only when a session starts. */
export function showHarness(workspace: string, agentId: string): ShownHarness {
  const { workspace: parts, context } = readWorkspaceHarness(workspace, agentId);
  const record = buildHarnessRecord({ agentId, workspace: parts, run: null });
  return { workspaceDigest: workspaceHarnessDigest(record), record, context };
}

function summary(value: unknown): string {
  if (value === null) return "none";
  if (typeof value === "string") return /^[0-9a-f]{64}$/.test(value) ? value.slice(0, 16) : value;
  if (Array.isArray(value)) return value.length === 0 ? "none" : `${value.length}: ${value.map(item => (item as { name?: string; path?: string; id?: string }).name
    ?? (item as { path?: string }).path ?? (item as { id?: string }).id ?? "?").join(", ")}`;
  const object = value as Record<string, unknown>;
  if ("unreadable" in object) return `could not be read (${String(object.unreadable)})`;
  if ("active" in object) return object.active === true ? `active (trust mark ${String(object.trustMark).slice(0, 16)})` : `not active (${String(object.status)})`;
  if ("trusted" in object) return object.trusted === true ? `trusted (${String(object.reason)})` : `not trusted (${String(object.reason)})`;
  if ("state" in object) return object.state === "active" ? `${String(object.policyId)} (rules ${String(object.rulesSha256).slice(0, 16)})` : String(object.state);
  if ("signed" in object) return object.sha256 === null ? "none" : `${String(object.sha256).slice(0, 16)}${object.signed === true ? " (signed)" : " (signature does not verify)"}`;
  if ("planDigest" in object) return `${String(object.planDigest).slice(0, 16)}`;
  return Object.values(object).map(String).join(" ");
}

export function renderShownHarness(shown: ShownHarness): string[] {
  return [`Harness of agent ${shown.record.agentId} in this workspace, as a session started now would see it.`,
    `Workspace part digest: ${shown.workspaceDigest}`,
    ...Object.entries(shown.record.workspace).map(([name, value]) => `  ${label(name).padEnd(24)} ${summary(value)}`),
    "The model, prompt, tools offered and loop settings are fixed when a session starts, so the full harness digest is in",
    "that session's record: see amc session show <id> or amc harness verify <id>."];
}

export interface ResolvedRecord { readonly label: string; readonly record: HarnessRecord; readonly digest: string; readonly rows: number }

/** A session's last harness record, after its rows verify. */
async function sessionRecord(workspace: string, sessionId: string): Promise<ResolvedRecord> {
  const events = readNativeSessionEvents(workspace, sessionId);
  if (events.length === 0) throw new HarnessCliError(`No session ${sessionId} in this workspace.`);
  const report = await verifyAgentRun(workspace, sessionId, loadTrustContext());
  if (!report.integrityOk) throw new HarnessCliError(`Session ${sessionId} does not verify, so its harness record is not used. Check it with: amc agent-loop verify ${sessionId}`);
  const rows = harnessRowsOf(events);
  const last = rows.at(-1);
  if (last === undefined) throw new HarnessCliError(`Session ${sessionId} has no harness record (it started before harness records were kept).`);
  if (last.record === null || last.problem !== null) throw new HarnessCliError(`The harness record of session ${sessionId} could not be read (${last.problem ?? "unknown"}).`);
  return { label: `session ${sessionId}`, record: last.record, digest: harnessDigest(last.record), rows: rows.length };
}

function fileRecord(path: string): ResolvedRecord {
  let value: unknown;
  try { value = JSON.parse(boundedFile(path, 8 * 1024 * 1024).toString("utf8")); }
  catch (error) { throw new HarnessCliError(`${path} could not be read as JSON (${error instanceof Error ? error.message : "unreadable"}).`); }
  const candidate = value !== null && typeof value === "object" && "record" in value ? (value as { record: unknown }).record : value;
  const parsed = harnessRecordSchema.safeParse(candidate);
  if (!parsed.success) throw new HarnessCliError(`${path} is not a harness record (amc harness show --json writes one).`);
  return { label: `file ${path}`, record: parsed.data, digest: harnessDigest(parsed.data), rows: 1 };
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

/** A file holding a record, a harness digest some session in this workspace recorded, or a session id. */
export async function resolveHarnessRef(workspace: string, ref: string): Promise<ResolvedRecord> {
  if (existsSync(ref) && statSync(ref).isFile()) return fileRecord(ref);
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
  if (diff.movedWith.length > 0) lines.push(`Also moved because of those changes: ${names(diff.movedWith)}.`);
  if (diff.notCompared.length > 0) lines.push(`Not compared (one side has no session part): ${names(diff.notCompared)}.`);
  return lines;
}

export interface HarnessVerification { readonly sessionId: string; readonly digest: string; readonly matches: boolean; readonly changed: readonly string[]; readonly notRecomputed: readonly string[] }

/** Recompute the workspace part now and compare it with the session's record. */
export async function verifyHarness(workspace: string, sessionId: string): Promise<HarnessVerification> {
  const recorded = await sessionRecord(workspace, sessionId);
  const now = showHarness(workspace, recorded.record.agentId).record;
  const diff = diffHarnessRecords({ ...recorded.record }, now);
  const changed = [...diff.changed, ...diff.movedWith];
  return { sessionId, digest: recorded.digest, matches: changed.length === 0, changed, notRecomputed: diff.notCompared };
}

export function renderVerification(result: HarnessVerification): string[] {
  return [`Session ${result.sessionId}: harness ${result.digest}`,
    result.matches ? "The workspace part still matches this workspace now." : `No longer matches this workspace: ${names(result.changed)}.`,
    `Not recomputed (fixed when a session starts): ${names(result.notRecomputed)}.`];
}
