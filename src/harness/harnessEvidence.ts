/**
 * HP-35 evidence: every native composition (a session's open and each resume, so each chat turn too) builds the harness
 * record and writes it as one signed `HARNESS_RECORD` audit row through the session's own writer, beside the
 * composition provenance row, before the first model request of that run. A row is written only when the digest
 * differs from the session's last one, so a harness that changed between two turns of one session leaves a second row
 * and an unchanged one leaves none. Sessions from before HP-35 have no row and read as "no harness record".
 */
import type { NativeContextSession } from "../agent/loopTypes.js";
import type { LoopRoute } from "../agent/stepRunner.js";
import type { CompositionSource } from "../prompt/context/compositionProvenance.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { buildHarnessRecord, harnessDigest, workspaceHarnessDigest, type RunHarness } from "./harnessRecord.js";
import { HARNESS_AUDIT, harnessRowsOf } from "./harnessRows.js";
import { readWorkspaceHarness } from "./harnessWorkspace.js";

function sessionIdentity(events: readonly EvidenceEvent[]): { agentId: string | null; compositionDigest: string | null; policyDigest: string | null } {
  const open = events.find(row => row.event_type === "session/open");
  let meta: Record<string, unknown> = {};
  try { meta = open === undefined ? {} : JSON.parse(open.meta_json) as Record<string, unknown>; } catch { meta = {}; } // no open row: fields stay null
  const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
  return { agentId: text(meta.agentId), compositionDigest: text(meta.compositionDigest), policyDigest: text(meta.policyDigest) };
}

/** The run half from what the composition already digested: its provenance sources, the route and the open row. */
export function runHarness(input: { route: LoopRoute; fallbacks?: readonly { readonly providerId: string; readonly model: string }[];
  sources: readonly CompositionSource[]; compositionDigest: string | null; policyDigest: string | null }): RunHarness {
  return {
    model: { providerId: input.route.providerId, model: input.route.model },
    fallbackRoutes: (input.fallbacks ?? []).map(({ providerId, model }) => ({ providerId, model })),
    providerParams: sha256Hex(canonicalize(input.route.params ?? {})),
    loopSettings: input.policyDigest,
    systemPrompt: sha256Hex(canonicalize(input.sources.filter(source => source.kind === "prompt").map(({ id, digest }) => ({ id, digest })))),
    offeredTools: input.sources.find(source => source.kind === "tool" && source.id === "offered-tools")?.digest ?? null,
    composition: input.compositionDigest
  };
}

/** Builds the record for this composition and writes a row when its digest differs from the session's last one. */
export function recordHarnessRecord(session: NativeContextSession, input: { route: LoopRoute;
  fallbacks?: readonly { readonly providerId: string; readonly model: string }[]; sources: readonly CompositionSource[] }): void {
  const events = session.readEvents();
  const last = harnessRowsOf(events).at(-1)?.harnessDigest ?? null;
  const identity = sessionIdentity(events);
  let row: Record<string, unknown>;
  try {
    const { workspace, context } = readWorkspaceHarness(session.workspace, identity.agentId ?? "default");
    const record = buildHarnessRecord({ agentId: identity.agentId ?? "default", workspace, run: runHarness({ ...input, ...identity }) });
    const digest = harnessDigest(record);
    if (digest === last) return;
    row = { harnessDigest: digest, workspaceDigest: workspaceHarnessDigest(record), record, context };
  } catch (error) {
    // Recorded, never a refusal: a record that cannot be built must not stop a session that ran before HP-35.
    row = { harnessDigest: null, problem: `record-not-built:${(error instanceof Error ? error.name : "error").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40)}` };
  }
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { schemaVersion: "2026-11-24", auditType: HARNESS_AUDIT, sessionId: session.sessionId, ...row } });
}
