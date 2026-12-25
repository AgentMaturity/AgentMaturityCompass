/**
 * Assemble's Build and Review (P1-60; design §10.2). Build runs the approved plan: refusals first (owner mode,
 * the signing key, the baseline Enforce manifest through proposeEnforceResourceLifecycle, the native session's
 * admission as Studio's native task route checks it, and the principal its lease will name, P1-78), then the deterministic executors (the revised typed graph, the
 * agent's preset merged into the signed presets file), and journals the native build session in its revision before
 * anything starts it: the router starts it after the transition commits, on the live NativeTaskService Studio already
 * holds (`context.nativeTasks.service`), never a second instance. Further turns, cancel and resume go through Studio's
 * native task API under the session's owner, with the task's own cursor contract. Review reads each session through its
 * owner, refuses one that is not the start Build journaled, or that runs or has failed, and records AMC's verifyAgentRun
 * as an integrity self-check, the session and its validation as synthetic_example on the stub provider, the session's
 * effective-policy receipts and their downgrades, its four execution phases, Enforce's evaluation, capabilities and
 * limitations, and the agent's lifecycle stage as recorded (Assemble advances none: LIFECYCLE_SEAM_KEY).
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { actionEvidenceCoverage } from "../actions/actionEvidenceCoverage.js";
import { runErasureRefusal, runErasureStatusName, soundBesideOpenSessions, verifyAgentRun, waitingSessions } from "../agent/runReport.js";
import { HEAD_ANCHOR_IDENTITY_CHANGED_NOTE, HEAD_ANCHOR_REANCHOR_NOTE } from "../session/ledgerHeadAnchor.js";
import type { NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import { readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { EXECUTION_PHASES, type ExecutionPhase, type ExecutionStatus } from "../execution/executionContract.js";
import { executionStatusFor } from "../execution/executionStatus.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { getPrivateKeyPem } from "../crypto/keys.js";
import { readAndVerifyArtifactFileSignature } from "../lifecycle/artifactSignature.js";
import { lifecyclePath, lifecycleStages } from "../lifecycle/lifecycle.js";
import { evaluateEnforceResourceLifecycle, projectEnforceResourceLifecycleStatus, proposeEnforceResourceLifecycle } from "../enforce/resourceManifest.js";
import { writeTypedMultiAgentGraph } from "../fleet/typedGraph.js";
import { LeasePrincipalRefused, resolveLeasePrincipal } from "../leases/leasePrincipal.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { openLedger } from "../ledger/ledger.js";
import { assertOwnerMode } from "../mode/mode.js";
import { readPresets, savePresets } from "../presets/agentPresets.js";
import { registryStatus, residencyRefusalWords } from "../residency/admissionWords.js";
import { assertNativeExecutionIdentity, NativeAdmissionError } from "../studio/nativeAdmission.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash } from "../studio/nativeTaskDescriptors.js";
import { nativeTaskStartSchema } from "../studio/nativeTaskInput.js";
import { assertNativeStorageAdmission, isResidencyTurnWords } from "../studio/nativeResidency.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskStartRequest, type NativeTaskView } from "../studio/nativeTaskTypes.js";
import { planRequiresAgentLease } from "../tools/guards/compiledPolicyGuard.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { buildVerifierReport } from "../trust/verifierReport.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { A4ProducerContext, A4ProducerResult } from "./a4RouterStages.js";
import { errorCodeOf } from "./aspireUnderstand.js";
import { ASSEMBLE_CLAIM_BOUNDARY, assembleSpecOf, LIFECYCLE_SEAM_KEY, presetIdOf, proposedFor, STUB_WORDING } from "./spec/assemble.js";
import { answerValues, listValue } from "./spec/aspire.js";
import { fail, relPath } from "./stages/common.js";

/** States in which a session may still change what it did: Review waits for them. */
const RUNNING = new Set<NativeTaskView["state"]>(["starting", "running", "cancel-requested", "releasing", "verifying"]);

/** The native task actor for `agentId` on this Studio session (the service keys every task by its principal). */
export const nativeActor = (native: NativeTaskApiContext, agentId: string): NativeTaskActor => ({ principalId: native.principalId, demo: native.demo, agentId });

function requireNative(ctx: A4ProducerContext): NativeTaskApiContext {
  if (ctx.native === undefined) throw fail(409, "A4_NOT_READY", "Native build sessions run through Studio's native task service.", { reasonCodes: ["NATIVE_TASKS_UNAVAILABLE"] });
  return ctx.native;
}
/** A native service or admission refusal keeps its status, public code and fixed detail codes (a residency refusal's reason and detail). */
function nativeRefusal(error: unknown): unknown {
  if (error instanceof NativeTaskServiceError) return fail(error.statusCode, error.code, error.message, error.detail);
  if (error instanceof NativeAdmissionError) return fail(error.statusCode, error.code, error.message);
  return error;
}

interface PlannedSession {
  readonly planTaskId: string;
  readonly taskId: string;
  readonly ownerKey: string;
  readonly ownerUsername: string;
  readonly start: NativeTaskStartRequest;
}
type Session = { provider: NativeTaskStartRequest["provider"]; model: string | null; tools: "none" | "workspace"; toolsDigest: string | null; toolNames?: string[]; maxSteps: number; maxTokens: number };

/**
 * P1-78 before Build writes anything: a workspace-tools session under a plan whose identity-binding requires an agent
 * lease (L0-IDN-01) runs under a lease Studio's native service mints for the session's principal (P1-67), and it
 * refuses one that is not an active local users.yaml user under a plan that also requires a principal. The same
 * principal (`session:<plane>:<userId>`, as the service keys it) is resolved here, so that refusal (409
 * PRINCIPAL_UNRESOLVED) comes before the graph, the preset or the journaled session, never after the step is recorded.
 * A plan that does not verify reads as requiring both (the service refuses to start under it too). Read-only.
 */
function assertSessionPrincipal(workspace: string, principalId: string): void {
  let leased = true;
  try {
    leased = planRequiresAgentLease(loadActiveCompiledPolicy(workspace));
  } catch {
    // Unverifiable: resolved as if required (fail closed); the service refuses to start under it as well.
  }
  if (!leased) return;
  try {
    resolveLeasePrincipal(workspace, principalId.startsWith("session:") ? principalId.slice("session:".length) : null);
  } catch (error) {
    if (error instanceof LeasePrincipalRefused) {
      throw fail(409, "PRINCIPAL_UNRESOLVED", `${error.message.replace(/^PRINCIPAL_UNRESOLVED: /, "")}. No build session was journaled and nothing was written; `
        + "sign in as an active local users.yaml user.");
    }
    throw error;
  }
}

/**
 * The native session Build journals: admitted as Studio's native task route admits it (read-only refusal, the human
 * execution identity, the principal its lease will name) and checked against the live service's configuration, which
 * must still offer the approved provider (credential configured), tool scope (same digest) and validation config (same
 * sha256). Read-only.
 */
async function plannedSession(ctx: A4ProducerContext, spec: Record<string, unknown>, requested: string[]): Promise<PlannedSession> {
  const native = requireNative(ctx);
  const agentId = ctx.state.project.agent_id;
  const session = spec.session as Session;
  const task = (spec.plan as Array<{ id: string; executor: string; prompt?: string }>).find((entry) => entry.executor === "native_turn");
  if (task?.prompt === undefined) throw fail(409, "A4_NOT_READY", "The plan names no native build turn; propose again.", { reasonCodes: ["PLAN_STALE"] });
  if (!native.executionAllowed()) throw fail(403, "NATIVE_READ_ONLY", "Workspace signatures require read-only operation; no build session was started.");
  try {
    assertNativeStorageAdmission(ctx.workspace); // the start's own residency refusal, before the graph, the preset or the journaled session
    assertNativeExecutionIdentity({ actor: native.admissionActor, provider: session.provider, tools: session.tools });
  } catch (error) {
    throw nativeRefusal(error);
  }
  if (session.tools === "workspace") assertSessionPrincipal(ctx.workspace, native.principalId);
  const config = await native.service.configuration(nativeActor(native, agentId)).catch((error: unknown) => {
    throw nativeRefusal(error);
  });
  const offered = config.providers.find((provider) => provider.id === session.provider);
  if (offered === undefined) throw fail(409, "A4_NOT_READY", `Studio does not offer ${session.provider}.`, { reasonCodes: ["PROVIDER_NOT_OFFERED"] });
  if (offered.credential !== null && !offered.credential.configured) {
    throw fail(409, "A4_NOT_READY", `Configure the credential ${offered.credential.ref} for ${session.provider} first.`, { reasonCodes: ["CREDENTIAL_NOT_CONFIGURED"] });
  }
  if (session.tools === "workspace" && (!config.scope.ready || config.scope.digest !== session.toolsDigest)) {
    throw fail(409, "A4_NOT_READY", "The signed tool scope is not ready or changed since the plan was approved; propose again.", { reasonCodes: ["SCOPE_CHANGED"] });
  }
  const preset = spec.preset as Session & { approveTools?: string };
  if (session.tools === "workspace" &&
      ((requested.length && canonicalize(session.toolNames ?? []) !== canonicalize(requested)) ||
        (session.toolNames && (preset.approveTools !== "WRITE_HIGH" || session.toolsDigest !== preset.toolsDigest ||
          canonicalize(session.toolNames) !== canonicalize(preset.toolNames ?? []) ||
          session.toolNames.some(name => !config.scope.tools.some(tool => tool.name === name)))))) {
    throw fail(409, "A4_NOT_READY", "This plan cannot enforce your tool selection. Propose the build again and review the list before approval.",
      { reasonCodes: ["SCOPE_CHANGED"] });
  }
  const plan = spec.validationPlan as { checkIds: string[]; configSha256: string | null };
  if (plan.checkIds.length > 0 && (!config.validation.ready || config.validation.configSha256 !== plan.configSha256)) {
    throw fail(409, "A4_NOT_READY", "The validation config is not ready or changed since the plan was approved; propose again.", { reasonCodes: ["VALIDATION_CONFIG_CHANGED"] });
  }
  const allowed = session.toolNames ?? config.scope.tools.map(tool => tool.name);
  if (plan.checkIds.some(id => !config.validation.checks.some(check => check.id === id && allowed.includes(check.requiredTool)))) {
    throw fail(409, "A4_NOT_READY", "A selected check is unavailable or needs a tool outside this plan. Review the checks and selected tools.",
      { reasonCodes: ["ANSWER_INVALID:validation"] });
  }
  const clientRequestId = randomUUID();
  const start: NativeTaskStartRequest = { clientRequestId, agentId, provider: session.provider, ...(session.model === null ? {} : { model: session.model }),
    tools: session.tools, ...(session.tools === "workspace" ? { toolsDigest: session.toolsDigest! } : {}),
    ...(session.tools === "workspace" ? { toolNames: [...allowed].sort() } : {}),
    ...(plan.checkIds.length > 0 ? { validation: { configSha256: plan.configSha256!, checkIds: plan.checkIds } } : {}),
    prompt: task.prompt, maxSteps: Math.min(session.maxSteps, config.limits.maxSteps), maxTokens: Math.min(session.maxTokens, config.limits.maxTokens) };
  // The body Studio's service parses: one it would refuse is never journaled (Review could never pass on it).
  const parsed = nativeTaskStartSchema.safeParse(start);
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")));
    throw fail(409, "A4_NOT_READY", "The approved plan's build session is not a body Studio's native tasks accept; change the answers and propose again.",
      { reasonCodes: [...(fields.has("validation") ? ["ANSWER_INVALID:validation"] : []), ...(fields.has("prompt") ? ["ANSWER_INVALID:capabilities"] : []),
        ...(fields.has("validation") || fields.has("prompt") ? [] : ["NATIVE_INPUT_INVALID"])] });
  }
  return { planTaskId: task.id, taskId: nativeTaskId(native.principalId, clientRequestId), ownerKey: ctx.principal.key, ownerUsername: ctx.principal.username, start };
}

/** Starts a journaled session after its transition committed; an exact retry of the same body answers the same task. */
async function startSession(native: NativeTaskApiContext, planned: PlannedSession): Promise<Record<string, unknown>> {
  try {
    const view = await native.service.start(nativeActor(native, planned.start.agentId), planned.start);
    return { taskId: view.taskId, state: view.state, sessionId: view.sessionId, error: view.error === null ? null : view.error.slice(0, 300) };
  } catch (error) {
    return { taskId: planned.taskId, state: null, sessionId: null, error: errorCodeOf(error, "NATIVE_START_FAILED") };
  }
}

/** The pending Enforce changes against the agent's signed baseline manifest (dry run); a baseline that does not verify refuses. */
function enforcePreview(workspace: string, agentId: string) {
  let proposal: ReturnType<typeof proposeEnforceResourceLifecycle>;
  try {
    proposal = proposeEnforceResourceLifecycle({ workspace, agentId });
  } catch (error) {
    throw fail(409, "A4_NOT_READY", "The agent's Enforce baseline manifest cannot be read.", { reasonCodes: [errorCodeOf(error, "BASELINE_MANIFEST_UNREADABLE")] });
  }
  if (!proposal.validation.signature.valid) throw fail(409, "A4_NOT_READY", "The agent's Enforce baseline manifest is not validly signed.", { reasonCodes: ["MANIFEST_SIGNATURE_INVALID"] });
  const { diff } = proposal;
  return { proposalId: proposal.proposalId, expectedManifestId: proposal.expectedManifestId, currentManifestId: proposal.currentManifestId, summary: proposal.summary,
    added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length, validation: proposal.validation.status };
}

/**
 * Build (after the direction gate is consumed, or again at `built` when its session never started: buildRetryAllowed;
 * owner, owner mode: it signs the workspace presets file). Every refusal runs before the first write. The router refuses Build (409 RESOURCE_DRIFTED) before it runs when a resource the
 * approved revision bound has moved.
 * ponytail: as at Aspire, the graph and preset are written before the transition that records them; a head that moves in
 * between leaves them written (the same approved bytes), and Build run again is refused as drifted.
 */
export async function buildAssemble(ctx: A4ProducerContext): Promise<A4ProducerResult> {
  const { workspace } = ctx;
  const agentId = ctx.state.project.agent_id;
  assertOwnerMode(workspace, "a4 build");
  const { spec, answers } = assembleSpecOf(ctx.state);
  if (!proposedFor(spec, answers)) throw fail(409, "A4_NOT_READY", "Build runs the proposed plan; propose it again first.", { reasonCodes: ["PLAN_STALE"] });
  const native = spec.path === "native";
  getPrivateKeyPem(workspace, "artifact-seal"); // P1-08: the key savePresets signs with (BUNDLE)
  const preview = enforcePreview(workspace, agentId);
  const presets = native ? readPresets(workspace) : null;
  if (presets !== null && !presets.ok) throw fail(409, "A4_NOT_READY", "The workspace presets file does not verify; restore it or re-sign it.", { reasonCodes: ["PRESETS_UNTRUSTED"] });
  const planned = native ? await plannedSession(ctx, spec, listValue(answerValues(answers).get("tools")).sort()) : null;
  const graph = writeTypedMultiAgentGraph({ workspace, graph: spec.graph });
  const files = [{ writer: "typed-graph", path: relPath(workspace, graph.graphPath), sha256: sha256Hex(readFileSync(graph.graphPath)) }];
  let preset: { id: string; sha256: string } | null = null;
  if (presets?.ok === true) {
    const id = presetIdOf(agentId);
    savePresets(workspace, [...presets.presets.filter((one) => one.id !== id), spec.preset]);
    // Hashed as a verified read gives it, the value composition.presetSha256 recomputes.
    const written = readPresets(workspace);
    const found = written.ok ? written.presets.find((one) => one.id === id) : undefined;
    preset = found === undefined ? null : { id, sha256: sha256Hex(canonicalize(found)) };
  }
  const checkIds = listValue((spec.validationPlan as { checkIds?: unknown }).checkIds);
  const sessions = planned === null ? [] : [{ planTaskId: planned.planTaskId, taskId: planned.taskId, ownerKey: planned.ownerKey, ownerUsername: planned.ownerUsername,
    start: planned.start }];
  const out = (label: string, body: unknown) => ({ output: "build", label: `assemble build: ${label}`, lane: "implementation" as const, method: null, body });
  return {
    outputs: [out("Enforce resource-change preview (dry run against the signed baseline)", preview), out(`typed graph written (${files[0]!.path})`, files[0]),
      ...(preset === null ? [] : [out(`preset ${preset.id} signed into .amc/agents.yaml`, preset)]),
      ...sessions.map((session) => out(`native build session ${session.taskId} journaled (it starts once this step is recorded)`,
        { taskId: session.taskId, planTaskId: session.planTaskId, provider: session.start.provider, tools: session.start.tools }))],
    spec: { ...spec, build: { files, preview, preset, sessions,
      validation: checkIds.length > 0 ? { configSha256: (spec.validationPlan as { configSha256: string | null }).configSha256, checkIds } : null } },
    ...(planned === null ? {} : { afterCommit: async () => ({ sessions: [await startSession(requireNative(ctx), planned)] }) })
  };
}

/**
 * AMC's verifyAgentRun over one session as a VerifierReportV1: integrity of bytes under this workspace's keys, never a
 * claim. A session with no head event has no bytes to bind a report to: not evaluated (NO_HEAD_EVENT), no report.
 */
async function sessionIntegrity(workspace: string, sessionId: string, headEventHash: string | null) {
  if (headEventHash === null) return { integrityOk: null, ok: null, anchored: null, report: null, notEvaluated: "NO_HEAD_EVENT", erasure: null };
  const trust = loadTrustContext();
  // The erasure lookup agent-loop verify uses: a signed erasure or restored input is its own status, never a plain pass.
  // Review has no way to accept one, so it reads as not verified, with the status named.
  const verification = await verifyAgentRun(workspace, sessionId, trust, { reportSubjectErasures: true });
  const erasureReason = runErasureRefusal(verification);
  // HP-56: a workspace identity changed at this path is not a pass either; Review cannot accept it.
  const erasure = erasureReason !== undefined ? { status: runErasureStatusName(verification), reason: erasureReason }
    : verification.headAnchor?.status === "identity-changed" ? { status: "head-anchor-identity-changed", reason: HEAD_ANCHOR_IDENTITY_CHANGED_NOTE }
    : verification.headAnchor?.status === "reanchor-needed" ? { status: "head-anchor-reanchor-needed", reason: HEAD_ANCHOR_REANCHOR_NOTE }
    // M2-3: payloads Review could not evaluate (a locked vault) are their own status, never a pass.
    : verification.payloadsNotEvaluated?.length ? { status: "payloads-not-evaluated", reason: `${verification.payloadsNotEvaluated.length} payload(s) could not be read (the vault holding their key is locked).` } : null;
  const anchored = verification.trustRoot.anchored;
  // Another chat of the folder that is open now (somebody talks to the agent, for example) says nothing about this session: it is named, and it blocks nothing.
  const sound = soundBesideOpenSessions(verification), waits = sound ? waitingSessions(verification) : [];
  const report = buildVerifierReport({ artifact: { kind: "agent-run", path: `session:${sessionId}`, sha256: headEventHash }, context: trust, warnings: waits.slice(0, 32),
    integrityErrors: [...(erasure === null ? [] : [`${erasure.status}: ${erasure.reason}`]), ...verification.ledgerErrors, ...verification.sessionChainErrors.filter((line) => !waits.includes(line)),
      ...verification.unsignedRowIds.map((id) => `unsigned row ${id}`)].slice(0, 32),
    signatures: verification.trustRoot.monitorAdmission ? [verification.trustRoot.monitorAdmission] : [],
    anchoring: { status: anchored ? "anchored" : "unanchored", detail: anchored ? null : "no expected monitor fingerprint: workspace-key-consistency" } });
  return { integrityOk: sound && erasure === null, ok: verification.ok && erasure === null, anchored, report, notEvaluated: null, erasure };
}

type ReceiptMeta = { auditType?: unknown; receiptId?: unknown; artifactSha256?: unknown; compiledPolicy?: { digest?: unknown } | null; downgrades?: unknown };
type PolicyReceipt = { receiptId: string; sha256: string; policyDigest: string | null; downgrades: string[] };
const metaOf = (row: EvidenceEvent): ReceiptMeta => {
  try {
    const meta: unknown = JSON.parse(row.meta_json);
    return typeof meta === "object" && meta !== null ? meta as ReceiptMeta : {};
  } catch {
    return {};
  }
};

/** One session's rows from the workspace ledger, every row re-verified (readBudgetEvents); "none" with no ledger. */
function verifiedSessionRows(workspace: string, sessionId: string): EvidenceEvent[] | "none" | "unverified" {
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return "none";
  const ledger = openLedger(workspace, { readonly: true });
  try {
    ledger.db.exec("BEGIN");
    return readBudgetEvents(workspace, ledger).filter((row) => row.session_id === sessionId);
  } catch {
    return "unverified"; // reported as LEDGER_UNVERIFIED by each caller
  } finally {
    if (ledger.db.inTransaction) ledger.db.exec("COMMIT");
    ledger.close();
  }
}

/**
 * HP-35: the harness the build session recorded, read from its verified rows, so a release names the harness it was
 * built and reviewed with. Verified digests and problem codes are kept apart (review L3): a problem never sits in the
 * digest list. `none` means the session has no harness row: it started before harness records, or its composition wrote
 * none (the two cannot be told apart from the rows). Follow-up for lane evolve: refuse a release whose build session has
 * no verified record.
 */
export function buildSessionHarness(workspace: string, sessionId: string):
  { status: "recorded"; digests: string[]; problems: string[] } | { status: "none" | "unverified" } {
  const rows = verifiedSessionRows(workspace, sessionId);
  if (rows === "unverified") return { status: "unverified" };
  const harness = rows === "none" ? [] : harnessRowsOf(rows);
  if (harness.length === 0) return { status: "none" };
  return { status: "recorded", digests: [...new Set(harness.flatMap(row => row.harnessDigest === null ? [] : [row.harnessDigest]))],
    problems: [...new Set(harness.flatMap(row => row.problem === null ? [] : [row.problem]))] };
}

/**
 * The session's effective-policy receipts (src/policy/effectivePolicyReceipt.ts), listed from its signed, chained
 * `EFFECTIVE_POLICY` ledger rows (every row re-verified, readBudgetEvents), never from the editable receipt directory.
 * Each row's receipt file must be there with a valid artifact signature over bytes whose sha256 is the row's
 * `artifactSha256`; a missing or mismatched one makes the whole record unverified (RECEIPT_MISSING, never absent). The
 * downgrades are the ledger rows'.
 */
function effectivePolicyOf(workspace: string, sessionId: string): { status: "evaluated" | "not_evaluated" | "unverified"; reason: string | null;
  receipts: PolicyReceipt[]; downgrades: string[]; unverified: number } {
  const unverified = (reason: string, receipts: PolicyReceipt[] = [], downgrades: string[] = [], problems = 1) =>
    ({ status: "unverified" as const, reason, receipts, downgrades, unverified: problems });
  const rows = verifiedSessionRows(workspace, sessionId);
  if (rows === "none") return { status: "not_evaluated", reason: "NO_EFFECTIVE_POLICY_RECEIPT", receipts: [], downgrades: [], unverified: 0 };
  if (rows === "unverified") return unverified("LEDGER_UNVERIFIED");
  const metas = rows.filter((row) => row.event_type === "audit").map(metaOf).filter((meta) => meta.auditType === "EFFECTIVE_POLICY");
  const receipts: PolicyReceipt[] = [];
  const problems: string[] = [];
  for (const meta of metas) {
    const receiptId = typeof meta.receiptId === "string" && /^epr_[0-9a-f-]{36}$/.test(meta.receiptId) ? meta.receiptId : null;
    const sha256 = typeof meta.artifactSha256 === "string" ? meta.artifactSha256 : null;
    receipts.push({ receiptId: String(meta.receiptId), sha256: String(meta.artifactSha256),
      policyDigest: typeof meta.compiledPolicy?.digest === "string" ? meta.compiledPolicy.digest : null, downgrades: listValue(meta.downgrades) });
    if (receiptId === null || sha256 === null) {
      problems.push("RECEIPT_ROW_INVALID");
      continue;
    }
    const checked = readAndVerifyArtifactFileSignature({ workspace, path: join(workspace, ".amc", "effective-policy", `${receiptId}.json`),
      artifactKind: "effective-policy-receipt", maxArtifactBytes: 1 << 20 });
    if (!checked.valid || checked.artifactBytes === null) problems.push(checked.reason === "artifact missing" ? "RECEIPT_MISSING" : "RECEIPT_SIGNATURE_INVALID");
    else if (sha256Hex(checked.artifactBytes) !== sha256) problems.push("RECEIPT_MISMATCH");
  }
  const downgrades = [...new Set(receipts.flatMap((receipt) => receipt.downgrades))].sort();
  if (problems.length > 0) return unverified(problems[0]!, receipts, downgrades, problems.length);
  return { status: receipts.length === 0 ? "not_evaluated" : "evaluated", reason: receipts.length === 0 ? "NO_EFFECTIVE_POLICY_RECEIPT" : null, receipts, downgrades, unverified: 0 };
}

const PHASE_SOURCES: Readonly<Record<ExecutionPhase, string>> = {
  admission: "native task descriptor (the runtime opened the session)", "model-completion": "the session's recorded turn ending",
  "side-effect-completion": "verified receipt chains of the session's journaled actions (sessionReceipts)", "evidence-verification": "verifyAgentRun (integrity self-check)"
};

/**
 * The four execution phases of one build session as P2-13's contract states them (P2-37; design §10.2): each phase's
 * state is the contract's own, and the detail says what it rests on (the turn ending, the receipt states, the anchoring).
 * A cancelled journaled call leaves `outcome_unknown`, which the contract reads `side-effect-completion: unknown`.
 */
export function executionPhaseRows(status: ExecutionStatus, turnEndReason: string | null, anchoring: string | null) {
  const detail: Readonly<Record<ExecutionPhase, string | null>> = {
    admission: null, "model-completion": turnEndReason?.slice(0, 64) ?? null,
    "side-effect-completion": status.receiptStates.length === 0 ? "no journaled actions" : [...new Set(status.receiptStates)].join(", "),
    "evidence-verification": anchoring
  };
  return EXECUTION_PHASES.map((phase) => ({ phase, status: status.phases[phase], detail: detail[phase], source: PHASE_SOURCES[phase] }));
}

/** The session's status from the contract: admitted (it has a session), its recorded ending, and AMC's integrity check. */
function executionPhases(workspace: string, view: NativeTaskView, integrity: Awaited<ReturnType<typeof sessionIntegrity>>) {
  // Studio feeds evidence-verification the same way: any verdict but a failure is verified (src/studio/nativeTaskService.ts).
  const status = executionStatusFor(workspace, { sessionId: view.sessionId!, admission: "admitted",
    turn: RUNNING.has(view.state) ? "running" : view.turnEndReason ?? (view.state === "failed" ? "error" : null),
    verified: integrity.notEvaluated !== null ? null : integrity.integrityOk === true });
  const anchoring = integrity.notEvaluated ?? (integrity.integrityOk !== true ? null : integrity.anchored === true ? "externally-anchored" : "workspace-key-consistency");
  return executionPhaseRows(status, view.turnEndReason, anchoring);
}

/**
 * The fields of a task that must be the start Build journaled (the approved plan's bytes): the task id is only the
 * owner's principal and the recorded request id, so a task started under that id with another body is someone else's
 * build. For closed sessions we also check the signed first submission below.
 */
function bindingMismatch(view: NativeTaskView, start: NativeTaskStartRequest): string[] {
  const selection = (value: { configSha256: string; checkIds: readonly string[] } | null | undefined) =>
    value === null || value === undefined ? null : canonicalize({ configSha256: value.configSha256, checkIds: [...value.checkIds] });
  const expected: Record<string, unknown> = { clientRequestId: start.clientRequestId, agentId: start.agentId, provider: start.provider, model: start.model ?? null,
    tools: start.tools, toolsDigest: start.toolsDigest ?? null, toolNames: canonicalize(start.toolNames ?? null), validationSelection: selection(start.validation), maxSteps: start.maxSteps, maxTokens: start.maxTokens };
  const actual: Record<string, unknown> = { clientRequestId: view.clientRequestId, agentId: view.agentId, provider: view.provider, model: view.model, tools: view.tools,
    toolsDigest: view.toolsDigest, toolNames: canonicalize(view.toolNames ?? null), validationSelection: selection(view.validationSelection), maxSteps: view.maxSteps, maxTokens: view.maxTokens };
  return Object.keys(expected).filter((key) => expected[key] !== actual[key]);
}
/** This binds the admitted request only. Later turns and provider-side processing remain separate evidence. */
const PROMPT_BINDING = "signed_first_submission_matched";

/**
 * A build session with no session to resume (never started, or failed before the runtime opened one): Build may run again
 * from `built` (BUILD_RETRYABLE), under every check a first Build passes (a4RouterStages.buildRetryAllowed).
 */
const RETRY = "BUILD_RETRYABLE";

/** A build session that never started or failed while storage admission holds every session: the reason in words, not "resume it". */
function assertNoResidencyHold(workspace: string, taskId: string, retryable: boolean): void {
  const held = registryStatus(workspace).held;
  if (held !== null) {
    throw fail(409, "A4_NOT_READY", residencyRefusalWords("registry_unverifiable", held, false),
      { reasonCodes: ["NATIVE_RESIDENCY_REFUSED", ...(retryable ? [RETRY] : []), `TASK:${taskId}`] });
  }
}

/**
 * One build session as its owner reads it now; refuses one that is not the journaled start (409 BUILD_SESSION_MISMATCH),
 * refuses while it runs or is still open (BUILD_SESSION_OPEN: Review takes closed sessions only), and names the way on
 * when it failed or never started.
 */
function settledView(ctx: A4ProducerContext, planned: PlannedSession): NativeTaskView {
  const native = requireNative(ctx);
  if (planned.ownerKey !== ctx.principal.key) {
    throw fail(409, "A4_NOT_READY", `Review reads build sessions through their owner's Studio session: ${planned.ownerUsername} reviews.`, { reasonCodes: ["SESSION_OWNER_REQUIRED"] });
  }
  let view: NativeTaskView;
  try {
    view = native.service.poll(nativeActor(native, ctx.state.project.agent_id), planned.taskId).task;
  } catch (error) {
    if (error instanceof NativeTaskServiceError && error.code === "NATIVE_TASK_NOT_FOUND") {
      assertNoResidencyHold(ctx.workspace, planned.taskId, true);
      throw fail(409, "A4_NOT_READY", "The build session never started: press Build again.", { reasonCodes: ["BUILD_FAILED", RETRY, `TASK:${planned.taskId}`] });
    }
    throw nativeRefusal(error);
  }
  const mismatch = bindingMismatch(view, planned.start);
  if (mismatch.length > 0) {
    throw fail(409, "BUILD_SESSION_MISMATCH", `Task ${planned.taskId} is not the build session the approved plan journaled (${mismatch.join(", ")} differ); request changes and build again.`,
      { reasonCodes: ["BUILD_SESSION_MISMATCH", ...mismatch.map((field) => `FIELD:${field}`), `TASK:${planned.taskId}`] });
  }
  if (RUNNING.has(view.state)) throw fail(409, "A4_NOT_READY", "A build session is still running; review once it settles.", { reasonCodes: ["BUILD_RUNNING", `TASK:${planned.taskId}`] });
  if (view.state === "failed" || view.sessionId === null) {
    // Failed before the runtime opened a session: nothing ran, so Build runs again (a session that ran is never replaced here).
    const retryable = view.state === "failed" && view.sessionId === null;
    assertNoResidencyHold(ctx.workspace, planned.taskId, retryable);
    throw fail(409, "A4_NOT_READY", retryable ? "The build session failed before it started: press Build again."
      : view.canResume ? `The build session failed; resume task ${planned.taskId} on Studio's Native Tasks page and review once it settles.`
        : `The build session failed and cannot be resumed yet: on Studio's Native Tasks page, open task ${planned.taskId}, press Release for later, then Resume session.`, { reasonCodes: ["BUILD_FAILED", ...(retryable ? [RETRY] : []), `TASK:${planned.taskId}`] });
  }
  // An idle or released session can still take turns (a released one is resumed first), and nothing re-reads its head
  // after Review: only a closed session (no turn, no resume) is the state approvers approve.
  if (view.state !== "closed") {
    throw fail(409, "A4_NOT_READY", `Close the build session before Review: on Studio's Native Tasks page, open task ${planned.taskId} and press Close and verify (resume a released one first), `
      + "which closes it, so it takes no turn after what is reviewed.", { reasonCodes: ["BUILD_SESSION_OPEN", `TASK:${planned.taskId}`, `STATE:${view.state}`] });
  }
  const start = nativeTaskStartSchema.safeParse(planned.start);
  const descriptor = new NativeTaskDescriptors(ctx.workspace).read(planned.taskId);
  if (!start.success || !descriptor || descriptor.principalId !== native.principalId || descriptor.agentId !== planned.start.agentId ||
      descriptor.sessionId !== view.sessionId || descriptor.taskId !== view.taskId || descriptor.trial || descriptor.detached || descriptor.forkedFrom ||
      descriptor.submissions[0]?.bodyHash !== taskBodyHash(start.data)) {
    throw fail(409, "BUILD_SESSION_MISMATCH", "The signed first submission does not match this build. Request changes and build again.",
      { reasonCodes: ["BUILD_SESSION_MISMATCH", "FIELD:firstSubmission", `TASK:${planned.taskId}`] });
  }
  return view;
}

/**
 * What Review would refuse for this caller now, read before anyone presses it: the codes settledView raises (BUILD_SESSION_OPEN,
 * BUILD_RUNNING, BUILD_FAILED, SESSION_OWNER_REQUIRED, ...), so the guide offers "Close the build session" and not Review too
 * early (readiness itself reads no native task). Empty off Assemble's Build step, or with no native service to ask.
 */
export function reviewRefusals(native: NativeTaskApiContext | undefined, state: A4ProducerContext["state"], principal: A4ProducerContext["principal"] | null,
  workspace: string): string[] {
  if (native === undefined || principal === null || state.project.stage !== "assemble" || state.project.step !== "built") return [];
  const sessions = (assembleSpecOf(state).spec.build as { sessions?: PlannedSession[] } | undefined)?.sessions ?? [];
  try {
    for (const planned of sessions) settledView({ native, principal, state, workspace } as A4ProducerContext, planned);
    return [];
  } catch (error) {
    const codes = (error as { detail?: { reasonCodes?: unknown } }).detail?.reasonCodes;
    return Array.isArray(codes) ? codes.map(String).filter((code) => !code.includes(":")) : [String((error as { code?: unknown }).code ?? "BUILD_SESSION_UNREAD")];
  }
}

/**
 * Studio's words for this caller's build session when a residency check refused its request (src/studio/nativeResidency.ts):
 * which kind of destination, why and the next step, for the project page. Null otherwise, or off Assemble's Build step.
 */
export function buildSessionRefusal(native: NativeTaskApiContext | undefined, state: A4ProducerContext["state"], principal: A4ProducerContext["principal"] | null): string | null {
  if (native === undefined || principal === null || state.project.stage !== "assemble" || state.project.step !== "built") return null;
  for (const planned of (assembleSpecOf(state).spec.build as { sessions?: PlannedSession[] } | undefined)?.sessions ?? []) {
    if (planned.ownerKey !== principal.key) continue;
    let error: string | null = null;
    try { error = native.service.poll(nativeActor(native, state.project.agent_id), planned.taskId).task.error; } catch { /* unread: reviewRefusals names why */ }
    if (isResidencyTurnWords(error)) return error;
  }
  return null;
}

/**
 * Whether Build may run again at `built` for this caller: every journaled session failed before the runtime opened it (or
 * never started), as its owner reads it (BUILD_RETRYABLE). The route still runs every check a first Build runs.
 */
export function buildRetryAllowed(native: NativeTaskApiContext | undefined, state: A4ProducerContext["state"], principal: A4ProducerContext["principal"],
  workspace: string): boolean {
  return reviewRefusals(native, state, principal, workspace).includes(RETRY);
}

/**
 * The agent's lifecycle stage as `lifecycle/state.json` records it, read without writing (lifecycleStatus writes a
 * default file when there is none): its `currentStage`, or not_evaluated with the reason when the file is absent,
 * unreadable or not this agent's. The file is unsigned: the record names what was read, never more.
 */
function lifecycleStageOf(workspace: string, agentId: string): { stage: string; reason: string | null } {
  let parsed: { agentId?: unknown; currentStage?: unknown } | null;
  try {
    parsed = JSON.parse(readFileSync(lifecyclePath(workspace, agentId), "utf8")) as { agentId?: unknown; currentStage?: unknown } | null;
  } catch (error) {
    return { stage: "not_evaluated", reason: (error as { code?: unknown }).code === "ENOENT" ? "LIFECYCLE_STATE_ABSENT" : "LIFECYCLE_STATE_UNREADABLE" };
  }
  return parsed?.agentId === agentId && (lifecycleStages as readonly unknown[]).includes(parsed.currentStage)
    ? { stage: String(parsed.currentStage), reason: null } : { stage: "not_evaluated", reason: "LIFECYCLE_STATE_INVALID" };
}

/**
 * Review: every build session settled and verified, its validation and action-evidence coverage, Enforce's evaluation
 * of the pending changes, and the capabilities and limitations, plan against built. The review is written into the
 * revision the completion gate binds, stub wording included.
 */
export async function reviewAssemble(ctx: A4ProducerContext): Promise<A4ProducerResult> {
  const { workspace } = ctx;
  const agentId = ctx.state.project.agent_id;
  const { spec, answers } = assembleSpecOf(ctx.state);
  const build = spec.build as { sessions?: PlannedSession[] } | undefined;
  if (build === undefined) throw fail(409, "A4_NOT_READY", "Nothing was built at this revision.", { reasonCodes: ["PRODUCED_AT_BUILD"] });
  const views = (build.sessions ?? []).map((planned) => settledView(ctx, planned));
  const outputs: Array<A4ProducerResult["outputs"][number]> = [];
  const sessions: Array<Record<string, unknown>> = [];
  for (const view of views) {
    const stub = view.provider === "stub";
    const sessionId = view.sessionId!;
    const integrity = await sessionIntegrity(workspace, sessionId, view.history.headEventHash);
    const executed = view.validation.checks.filter((check) => check.status === "passed" || check.status === "failed");
    // unit_tests_passing needs every pinned check executed and passed, and the session's validation passed (design §7 item 9).
    const pinned = view.validationSelection?.checkIds ?? [];
    const allPassed = pinned.length > 0 && view.validation.status === "passed"
      && pinned.every((id) => view.validation.checks.some((check) => check.id === id && check.status === "passed"));
    const coverage = actionEvidenceCoverage(workspace, sessionId);
    const effectivePolicy = effectivePolicyOf(workspace, sessionId);
    const harness = buildSessionHarness(workspace, sessionId);
    const phases = executionPhases(workspace, view, integrity);
    const agentFacing = stub ? { claimKind: "synthetic_example" as const, method: "synthetic" } : { claimKind: "self_reported" as const, method: null };
    outputs.push({ output: "review", lane: "implementation", ...agentFacing, label: `assemble review: build session ${sessionId}${stub ? " (stub provider: synthetic)" : ""}`,
      body: { taskId: view.taskId, sessionId, headEventHash: view.history.headEventHash, provider: view.provider, model: view.model, state: view.state,
        turnEndReason: view.turnEndReason, approvals: view.approvals.length, promptBinding: PROMPT_BINDING, phases } });
    outputs.push({ output: "review", lane: "implementation", ...agentFacing, ...(stub || executed.length === 0 ? {} : { method: "executed_test" }),
      label: `assemble review: validation of ${sessionId} (${view.validation.status})`, body: view.validation });
    outputs.push({ output: "review", lane: "implementation", method: null, label: `assemble review: action evidence coverage of ${sessionId}`, body: coverage });
    outputs.push({ output: "review", lane: "implementation", method: null, label: `assemble review: effective-policy receipts of ${sessionId} (${effectivePolicy.status})`,
      body: effectivePolicy });
    sessions.push({ taskId: view.taskId, sessionId, headEventHash: view.history.headEventHash, provider: view.provider, stub, promptBinding: PROMPT_BINDING,
      validation: { status: view.validation.status, passed: executed.filter((check) => check.status === "passed").length,
        failed: executed.filter((check) => check.status === "failed").length, pinned: pinned.length, allPassed },
      effectivePolicy: { status: effectivePolicy.status, reason: effectivePolicy.reason, downgrades: effectivePolicy.downgrades,
        receipts: effectivePolicy.receipts.map(({ receiptId, sha256, policyDigest }) => ({ receiptId, sha256, policyDigest })) }, phases,
      coverage: coverage.status === "evaluated" ? { status: coverage.status, calls: coverage.calls, linked: coverage.linked, unknown: coverage.unknown }
        : { status: coverage.status }, integrity, harness });
  }
  let evaluation: { decision: string; canApply: boolean; added: number; changed: number; removed: number } | { error: string };
  try {
    const result = evaluateEnforceResourceLifecycle({ workspace, agentId });
    evaluation = { decision: result.decision, canApply: result.canApply, added: result.diff.added.length, changed: result.diff.changed.length, removed: result.diff.removed.length };
  } catch (error) {
    evaluation = { error: errorCodeOf(error, "ENFORCE_EVALUATION_FAILED") };
  }
  const state = projectEnforceResourceLifecycleStatus({ workspace, agentId }).state;
  const enforce = { state, ...("error" in evaluation ? { decision: "block", error: evaluation.error, pending: 0 }
    : { ...evaluation, pending: evaluation.added + evaluation.changed + evaluation.removed }) };
  outputs.push({ output: "review", lane: "implementation", method: null, label: "assemble review: Enforce evaluation of the pending changes", body: enforce });
  const anyStub = sessions.some((session) => session.stub === true);
  // An external path's build is what the owner recorded at this revision (src/a4/assembleConnect.ts): built, never observed.
  const external = spec.path === "native" ? null : Object.fromEntries(["scaffold", "connect", "import"].map((what) => [what, ctx.state.chain
    .filter((link) => link.kind === "EVIDENCE_REF" && link.body.purpose === `assemble_${what}` && link.revisionNo === ctx.state.project.revision_no).length]));
  // Nothing maps a check or a session output to a capability: each one is not evaluated, whatever the provider.
  const capabilities = listValue(answerValues(answers).get("capabilities")).map((capability) => ({ capability, status: "not_evaluated", reason: anyStub ? "stub provider"
    : sessions.length === 0 ? external === null ? "no native build session" : "external path: AMC sees only what the gateway observes" : "listed in the build prompt; no check evaluated it" }));
  const limitations = [...(spec.unsupported as Array<{ id: string; what: string; key: string }>).map((entry) => `${entry.what} (${entry.key})`),
    ...((spec.claim as { notCovered?: string[] } | undefined)?.notCovered ?? []),
    ...sessions.flatMap((session) => ((session.effectivePolicy as { downgrades: string[] }).downgrades)
      .map((downgrade) => `effective-policy downgrade ${downgrade} in build session ${String(session.sessionId)}`))];
  // On the stub provider this list speaks about the agent, so it is an agent-facing ref: synthetic_example in the implementation lane.
  outputs.push({ output: "review", ...(anyStub ? { lane: "implementation" as const, claimKind: "synthetic_example" as const, method: "synthetic" }
    : { lane: "recommendation" as const, method: null }), label: "assemble review: capabilities and limitations, plan against built", body: { capabilities, limitations } });
  const executedAll = sessions.length > 0 && sessions.every((session) => (session.validation as { allPassed: boolean }).allPassed);
  const unitTestsPassing = anyStub ? "not_evaluated (stub provider)" : sessions.length === 0 ? "not_evaluated (no executed test)"
    : !executedAll ? "not_evaluated (checks pending, unavailable or failed)" : `evidence present (A4 advances the lifecycle after Activate's release, not here: ${LIFECYCLE_SEAM_KEY})`;
  return {
    outputs,
    notEvaluated: anyStub ? ["SYNTHETIC_VALUES", "STUB_PROVIDER"] : ["NO_OBSERVED_REF"],
    spec: { ...spec, review: { sessions, external, enforce, capabilities, limitations, lifecycle: { ...lifecycleStageOf(workspace, agentId), unitTestsPassing, advanced: false },
      wording: anyStub ? STUB_WORDING : null, claimBoundary: ASSEMBLE_CLAIM_BOUNDARY } }
  };
}
