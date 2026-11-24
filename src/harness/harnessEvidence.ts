/**
 * HP-35 evidence: every native composition (a session's open and each resume, so each chat turn too) builds the harness
 * record from the session's real inputs and writes it as one signed `HARNESS_RECORD` audit row through the session's own
 * writer, beside the composition provenance row, before the first model request of that run. A row is written only when
 * the digest differs from the session's last one. Before each later model request the toolset re-checks the workspace
 * part (cached reads, review M4) and writes a new row, with the same run part, when it moved. Sessions from before
 * HP-35 have no row and read as "no harness record".
 */
import type { NativeContextSession } from "../agent/loopTypes.js";
import type { LoopRoute } from "../agent/stepRunner.js";
import type { CompositionSource } from "../prompt/context/compositionProvenance.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { buildHarnessRecord, harnessDigest, workspaceHarnessDigest, type HarnessRecord, type RunHarness } from "./harnessRecord.js";
import { HARNESS_AUDIT, harnessRowsOf } from "./harnessRows.js";
import { runSettingsOf, type RunSettingExtras, type RunSettingInputs } from "./harnessSettings.js";
import { readWorkspaceHarness, type HarnessSources } from "./harnessWorkspace.js";

/** What the caller knows about the run beyond ComposedTurnOptions: its credentials home and the extra settings. */
export interface CallerHarnessInputs { readonly amcHome?: string; readonly extras?: RunSettingExtras }
/** What the session's toolset knows: the skill roots it reads, the skills it offers, its shell decision. */
export interface ToolsetHarnessInputs {
  readonly skillRoots: readonly string[];
  readonly offeredSkills: () => HarnessSources["skills"];
  readonly shell: { readonly decision: string; readonly optInSource: string | null };
  /** The toolset keeps the caller inputs the first record used, for its later re-checks. */
  readonly bindCaller?: (caller: CallerHarnessInputs | undefined) => void;
}

type Identity = { agentId: string; compositionDigest: string | null; policyDigest: string | null } | { problem: string };
function sessionIdentity(events: readonly EvidenceEvent[]): Identity {
  const open = events.find(row => row.event_type === "session/open");
  if (open === undefined) return { problem: "open-row-missing" };
  let meta: Record<string, unknown>;
  try { meta = JSON.parse(open.meta_json) as Record<string, unknown>; } catch { return { problem: "open-row-unreadable" }; } // L8: never "default"
  const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
  const agentId = text(meta.agentId);
  return agentId === null ? { problem: "open-row-unreadable" } : { agentId, compositionDigest: text(meta.compositionDigest), policyDigest: text(meta.policyDigest) };
}

/** The run half from what the composition already digested: its provenance sources, the route, the open row and the settings. */
function runHarness(input: { route: LoopRoute; fallbacks?: readonly { readonly providerId: string; readonly model: string }[];
  sources: readonly CompositionSource[]; compositionDigest: string | null; policyDigest: string | null; settings: RunHarness["settings"] }): RunHarness {
  return {
    model: { providerId: input.route.providerId, model: input.route.model },
    fallbackRoutes: (input.fallbacks ?? []).map(({ providerId, model }) => ({ providerId, model })),
    // L9: with a domain tag and the route, so a small settings object is never hashed alone.
    providerParams: sha256Hex(canonicalize({ domain: "amc.harness/provider-params/v1", providerId: input.route.providerId, model: input.route.model, params: input.route.params ?? {} })),
    loopSettings: input.policyDigest,
    systemPrompt: sha256Hex(canonicalize(input.sources.filter(source => source.kind === "prompt").map(({ id, digest }) => ({ id, digest })))),
    offeredTools: input.sources.find(source => source.kind === "tool" && source.id === "offered-tools")?.digest ?? null,
    composition: input.compositionDigest,
    settings: input.settings
  };
}

type Writer = Pick<NativeContextSession, "workspace" | "sessionId" | "recordProjectedEvidence">;
function write(session: Writer, row: Record<string, unknown>): void {
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { schemaVersion: "2026-11-24", auditType: HARNESS_AUDIT, sessionId: session.sessionId, ...row } });
}

/** L5: a problem row only when the session has not already recorded the same problem since its last good record. */
function writeProblem(session: Writer, events: readonly EvidenceEvent[], problem: string): void {
  const rows = harnessRowsOf(events);
  const lastGood = rows.map(row => row.problem === null).lastIndexOf(true);
  const sinceGood = rows.slice(lastGood + 1);
  if (!sinceGood.some(row => row.problem === problem)) write(session, { harnessDigest: null, problem });
}

const problemOf = (error: unknown): string => `record-not-built:${(error instanceof Error ? error.name : "error").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40)}`;

function sourcesOf(toolset: ToolsetHarnessInputs | undefined, caller: CallerHarnessInputs | undefined): HarnessSources {
  return { ...(caller?.amcHome === undefined ? {} : { amcHome: caller.amcHome }),
    ...(toolset === undefined ? {} : { skillRoots: toolset.skillRoots, skills: toolset.offeredSkills() }) };
}

function writeRecord(session: Writer, record: HarnessRecord, context: unknown, last: string | null): void {
  const digest = harnessDigest(record);
  if (digest !== last) write(session, { harnessDigest: digest, workspaceDigest: workspaceHarnessDigest(record), record, context });
}

/** Builds the record for this composition and writes a row when its digest differs from the session's last one. */
export function recordHarnessRecord(session: NativeContextSession, input: { route: LoopRoute;
  fallbacks?: readonly { readonly providerId: string; readonly model: string }[]; sources: readonly CompositionSource[];
  settings?: RunSettingInputs; caller?: CallerHarnessInputs; toolset?: ToolsetHarnessInputs }): void {
  const events = session.readEvents();
  const identity = sessionIdentity(events);
  if ("problem" in identity) { writeProblem(session, events, identity.problem); return; }
  input.toolset?.bindCaller?.(input.caller);
  try {
    const { workspace, context } = readWorkspaceHarness(session.workspace, identity.agentId, sourcesOf(input.toolset, input.caller));
    const extras = { ...input.caller?.extras, ...(input.toolset === undefined ? {} : { shell: input.toolset.shell }) };
    const run = runHarness({ ...input, ...identity, settings: runSettingsOf({ ...input.settings, route: input.route }, extras) });
    writeRecord(session, buildHarnessRecord({ agentId: identity.agentId, workspace, run }), context, harnessRowsOf(events).at(-1)?.harnessDigest ?? null);
  } catch (error) {
    // Recorded, never a refusal: a record that cannot be built must not stop a session that ran before HP-35.
    writeProblem(session, events, problemOf(error));
  }
}

/**
 * M4: before each later model request, the workspace part read again (cached reads) and a new row, with the run part of
 * the session's last record, when it moved. Does nothing before the first record or after a problem row.
 */
export function recheckHarnessRecord(session: Writer & { readEvents(): readonly EvidenceEvent[] }, toolset: ToolsetHarnessInputs, caller?: CallerHarnessInputs): void {
  const events = session.readEvents();
  const last = harnessRowsOf(events).at(-1);
  if (last?.record === null || last?.record === undefined) return;
  try {
    const { workspace, context } = readWorkspaceHarness(session.workspace, last.record.agentId, sourcesOf(toolset, caller));
    writeRecord(session, buildHarnessRecord({ agentId: last.record.agentId, workspace, run: last.record.run }), context, last.harnessDigest);
  } catch (error) {
    writeProblem(session, events, problemOf(error));
  }
}
