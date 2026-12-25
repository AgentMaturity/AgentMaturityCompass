/**
 * The A4 stage, gate and effect routes (P1-57; design §6, §9, §12.1). The six generic stage routes (understand,
 * confirm-understanding, explain, propose, build, review) plus answers run the fixed step order. Every stage registers
 * producers (P1-59…P1-62); a stage with none would take the "no producer registered" path, where the human-authored
 * content goes to the project's encrypted blob store, is signed as an `a4-stage-output` artifact outside any
 * transaction and is recorded as a `stage_output` ref (self_reported, lane implementation). A stage's producer runs on
 * rows checked under the step order before the transaction; each
 * of its outputs takes the same blob, signature and ref path, and the member's own text, when sent, is recorded beside it. Every write is governed (src/a4/a4Gates.ts): freeze refusal, readiness on rows read inside the
 * transaction, signing outside it. Decisions, consumption and effects reuse the slice A functions unchanged. Stage
 * modules register through src/a4/a4Stages.ts, which evaluation and effect lookups run first.
 */
import { rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import type { NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import { effectiveTrustTier, eventMeta, readerTrustFor } from "../claims/evidenceProvenance.js";
import { signArtifactFile } from "../lifecycle/artifactSignature.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { checkIndustryBinding } from "./industryBinding.js";
import { auditA4 } from "./a4Audit.js";
import { a4ProjectsRoot, putPrivate } from "./a4Blobs.js";
import { compactSpec, writeDerived } from "./a4Derived.js";
import { completeStage, inlineEffect, openEffectGate, reconcileForRetry, retryEffect, runA4Effect } from "./a4Effects.js";
import {
  assertAllowed, driftedSlots, evaluateFor, gateRowOf, governed, livePrincipal, loadA4State, pendingExecutors, recordDecision, refuseOnFreeze,
  requestChanges, requestGateAsync, RESOURCE_SLOTS
} from "./a4Gates.js";
import { gateRequestActor } from "./a4TransitionSigning.js";
import type { A4Action, A4ReadinessState } from "./a4Readiness.js";
// Function declarations only: a4Router.ts imports this module, so nothing here may read its bindings at load time.
import {
  a4Fail, assertNoSecrets, callOf, mutationResult, precheck, priorReplay, readJson, requirePrincipal, stageInput, type A4Route
} from "./a4Router.js";
import { flatSlots,
  a4ResourceDigestsSchema, clientRequestIdSchema, gatePolicyDigestOf, headSeqSchema, reasonSchema, type A4ChainLink, type A4Principal, type A4Question, type A4Stage, type A4Step
} from "./a4Schema.js";
import { STATIONS } from "../domains/stations.js";
import { INTEGRATION_PATHS } from "./assemblePaths.js";
import { CHOICES as ACTIVATE_CHOICES, PRODUCERS as ACTIVATE_PRODUCERS, QUESTIONS as ACTIVATE_QUESTIONS } from "./spec/activate.js";
import { PRODUCERS as ADAPT_PRODUCERS, QUESTIONS as ADAPT_QUESTIONS } from "./spec/adapt.js";
import {
  CHOICES as ASPIRE_CHOICES, hypothesisDigestOf, previousHypotheses, PRODUCERS as ASPIRE_PRODUCERS, QUESTIONS as ASPIRE_QUESTIONS, stageSpecOf, understandingCurrent
} from "./spec/aspire.js";
import { AUTONOMY, PRODUCERS as ASSEMBLE_PRODUCERS, QUESTIONS as ASSEMBLE_QUESTIONS } from "./spec/assemble.js";
import { openA4Store, type A4ChangeSpec, type A4RequestKey, type A4TransitionResult } from "./a4Store.js";
import { assertStagingRevocable, revokeStagingAfterDeny } from "./a4Deploy.js";
import { buildRetryAllowed } from "./assembleBuild.js";
import { handleAssembleRoute } from "./assembleResolve.js";
import { handleAdaptRoute } from "./adaptContextPlugin.js";
import { handleMechanicRoute } from "./a4Mechanic.js";

/** The choices here use the stage validators' values. Adapt uses the versioned catalog and carried stations. */
const aspireChoices: typeof ASPIRE_CHOICES = { ...ASPIRE_CHOICES, stations: STATIONS };
export const STAGE_CHOICES = {
  aspire: aspireChoices,
  assemble: { autonomy: AUTONOMY, path: INTEGRATION_PATHS },
  activate: ACTIVATE_CHOICES
};

/** Each stage's question bank as its lane publishes it (P1-59…P1-62). */
export const STAGE_QUESTIONS: Readonly<Record<A4Stage, readonly A4Question[]>> = {
  aspire: ASPIRE_QUESTIONS, assemble: ASSEMBLE_QUESTIONS, adapt: ADAPT_QUESTIONS, activate: ACTIVATE_QUESTIONS
};
/** Each stage's output producers; the generic no-producer path serves only a stage that has none. */
const STAGE_PRODUCERS: Readonly<Record<A4Stage, ReadonlyArray<{ readonly id: string }>>> = {
  aspire: ASPIRE_PRODUCERS, assemble: ASSEMBLE_PRODUCERS, adapt: ADAPT_PRODUCERS, activate: ACTIVATE_PRODUCERS
};

/** What a stage producer reads: rows checked under the step order, the live principal, the step's own input. */
export interface A4ProducerContext {
  readonly workspace: string;
  readonly state: A4ReadinessState;
  readonly principal: A4Principal;
  /** The live Studio native task service and this session's admission (Assemble's build sessions; never a second service). */
  readonly native?: NativeTaskApiContext;
  readonly level?: "novice" | "practitioner" | "expert";
  readonly spec?: Record<string, unknown>;
  readonly now: number;
}
/**
 * What one step records: AMC's outputs (each a signed stage_output ref, self_reported unless it derives from a stub-provider
 * session, which is synthetic_example; lane derived), and optionally a revision.
 */
export interface A4ProducerResult {
  readonly outputs: ReadonlyArray<{ readonly output: string; readonly label: string; readonly lane: "implementation" | "recommendation";
    readonly method: string | null; readonly body: unknown; readonly claimKind?: "self_reported" | "synthetic_example" }>;
  /** A new revision at the stage with this spec (the producer carries the answers). */
  readonly spec?: Record<string, unknown>;
  /**
   * Files the producer wrote and signed itself (Activate's monitor record under a4-releases/), each recorded beside the
   * step as its own ref: lane implementation, self_reported, never observed. `note` joins the ref's signed body.
   */
  readonly refs?: ReadonlyArray<{ readonly refKind: "monitor"; readonly refId: string; readonly sha256: string; readonly label: string;
    readonly note: Readonly<Record<string, unknown>> }>;
  /** Review only: the reason codes of the explicit not_evaluated output `reviewed` records without an observed ref. */
  readonly notEvaluated?: readonly string[];
  /** Signed onto the STEP body (checks whose result is no evidence ref, such as integrity self-checks). */
  readonly record?: Record<string, unknown>;
  /** Answered beside the transition (a replay answers it too). */
  readonly response?: Record<string, unknown>;
  /**
   * A post-commit effect the transition journaled (Assemble's build session start): run once the step is recorded, never
   * on a replay or a refused transition; its answer joins the response and is not stored for replays.
   */
  readonly afterCommit?: () => Promise<Record<string, unknown>>;
  /**
   * A producer that stages its workspace writes (Adapt's Build: the bytes held in memory by sha256) publishes them here,
   * inside the governed transition once its role, readiness, step and stale-head checks passed and before the revision
   * reads the resource digests; it returns the outputs and the specification as published. Called at most once a request.
   */
  readonly publish?: () => { readonly outputs: A4ProducerResult["outputs"]; readonly spec: Record<string, unknown> };
  /**
   * Undoes what `publish` wrote when the step is not recorded after it ran (the commit refused, or a replay answered
   * instead): the replaced bytes are put back, so no change stays behind that no revision records. Never called after
   * this run committed.
   */
  readonly rollback?: () => void;
}
/** A stage producer (src/a4/spec/<stage>.ts PRODUCERS) for one step route. */
export interface A4Producer {
  readonly id: string;
  readonly step: "understand" | "explain" | "propose" | "build" | "review";
  readonly run: (ctx: A4ProducerContext) => Promise<A4ProducerResult>;
}
const producerFor = (stage: A4Stage, step: string): A4Producer | undefined => STAGE_PRODUCERS[stage]
  .find((producer): producer is A4Producer => (producer as Partial<A4Producer>).step === step && typeof (producer as Partial<A4Producer>).run === "function");
const OBSERVED_TIERS = new Set(["OBSERVED", "OBSERVED_HARDENED"]);
const NO_PRODUCER = "NO_PRODUCER_REGISTERED";

type StepRoute = "answers" | "understand" | "confirm-understanding" | "explain" | "propose" | "build" | "review";
/** The fixed step order (design §9.1): the steps a route may start from, the step it records and the output it stores. */
const STEP_ROUTES: Record<StepRoute, { action: A4Action; from: readonly A4Step[] | null; to: A4Step | null; output: string | null }> = {
  answers: { action: "ask", from: null, to: "asked", output: null },
  understand: { action: "understand", from: ["asked"], to: null, output: "understanding" },
  "confirm-understanding": { action: "understand", from: ["asked"], to: "understood", output: null },
  explain: { action: "explain", from: ["understood"], to: "explained", output: "explanation" },
  propose: { action: "propose", from: ["explained"], to: "proposed", output: null },
  build: { action: "build", from: ["direction_approved"], to: "built", output: "build" },
  review: { action: "review", from: ["built"], to: "reviewed", output: "review" }
};
const UNDERSTANDING_STEPS: ReadonlySet<StepRoute> = new Set(["confirm-understanding", "explain", "propose"]);
const base = { expectedHeadSeq: headSeqSchema, clientRequestId: clientRequestIdSchema };
// Required on the no-producer path (stageStep); beside a producer it is the member's own statement, recorded next to AMC's.
const content = z.string().trim().min(1).max(65_536).optional();
const STEP_SCHEMAS = {
  answers: z.strictObject({ ...base, answers: z.array(z.strictObject({ questionId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/), value: z.unknown() })).min(1).max(200) }),
  understand: z.strictObject({ ...base, content }),
  // Corrections are new answers: POST …/answers, then understand again (design §9.3); a confirmation carries none.
  "confirm-understanding": z.strictObject({ ...base, confirmed: z.literal(true),
    checked: z.array(z.enum(["riskTier", "governance", "markets"])).max(3)
      .refine(ids => new Set(ids).size === ids.length, "Mark each answer only once.").optional(),
    corrections: z.union([z.string().max(0), z.array(z.string()).max(0)]).optional() }),
  explain: z.strictObject({ ...base, content, level: z.enum(["novice", "practitioner", "expert"]) }),
  propose: z.strictObject({ ...base, spec: z.record(z.string(), z.unknown()), parentRevisionNo: z.number().int().min(0).optional() }),
  build: z.strictObject({ ...base, content }),
  review: z.strictObject({ ...base, content })
} as const;

/**
 * The slots a revision binds: every slot a lane registered a recomputer for (the signed configs, Aspire's brief), as it
 * is now, and the gate policy in force; a slot nothing recomputes is not produced (null).
 */
function genericResourceDigests(workspace: string, state: A4ReadinessState) {
  const slot = (name: string): string | null => RESOURCE_SLOTS[name]?.(workspace, state.project.agent_id) ?? null;
  const group = (name: string, slots: readonly string[]) => Object.fromEntries(slots.map((key) => [key, slot(`${name}.${key}`)]));
  return a4ResourceDigestsSchema.parse({
    schema: "amc.a4-resource-digests/v1", brief: group("brief", ["contextGraphSha256", "agentConfigSha256"]),
    enforce: group("enforce", ["manifestId", "resourcesSha256", "snapshotBundleSha256"]), composition: group("composition", ["compositionDigest", "policyDigest", "presetSha256"]),
    graph: group("graph", ["typedGraphDigest"]),
    signedConfigs: group("signedConfigs", ["tools", "approvalPolicy", "budgets", "firewall", "actionPolicy", "opsPolicy"]),
    plan: group("plan", ["planDigest", "lockDigest", "journalEntrySha256"]), operatingProfile: group("operatingProfile", ["sha256", "activationSha256"]),
    context: group("context", ["contextPluginSha256", "promptPackSha256", "memoryPolicySha256"]),
    release: group("release", ["packageDigest", "imageDigest", "chartOrComposeDigest", "valuesDigest"]), gatePolicyDigest: gatePolicyDigestOf(state.chain)
  });
}

/**
 * A REVISION spec (as `appendRevision` writes it) for revision head + 1 at `stage`. An Adapt plan is stored once, by its
 * sha256, and the row binds the ref (a4Derived, P2-42).
 */
function revisionSpec(workspace: string, state: A4ReadinessState, stage: A4Stage, full: Record<string, unknown>, actorKey: string, ts: number): A4ChangeSpec {
  const projectId = state.project.project_id;
  const { spec, blobs } = compactSpec(stage, full);
  writeDerived(workspace, projectId, blobs);
  const revisionNo = state.project.revision_no + 1;
  const digests = genericResourceDigests(workspace, state);
  const values = { project_id: projectId, revision_no: revisionNo, stage, parent_revision_no: state.project.revision_no === 0 ? null : state.project.revision_no,
    spec_json: canonicalize(spec), spec_digest: sha256Hex(canonicalize(spec)), resource_digests_json: canonicalize(digests),
    resource_digests_sha256: sha256Hex(canonicalize(digests)), operating_scope_json: null, created_by_key: actorKey, ts };
  return { kind: "REVISION", stage, revisionNo, payload: { specDigest: values.spec_digest, resourceDigestsSha256: values.resource_digests_sha256 },
    sideRows: [{ table: "a4_revisions", values }], head: { revision_no: revisionNo } };
}

/**
 * The no-producer output: sealed into the project's blob store (personal text never enters the ledger), signed as an
 * `a4-stage-output` artifact before any transaction, and named by its path and ciphertext sha256.
 * A blob whose transition then fails is removed by the step route (its name is random-salted, so no other row names it).
 */
function writeStageOutput(route: A4Route, projectId: string, text: string): { refId: string; sha256: string } {
  const keySha256 = route.store.readChain(projectId)[0]?.body.projectPublicKeySha256;
  if (typeof keySha256 !== "string") throw a4Fail(409, "A4_INTEGRITY_FAILED", "The CREATED record names no project key.");
  const { blobRef } = putPrivate(route.workspace, projectId, Buffer.from(text, "utf8"), keySha256);
  const path = join(a4ProjectsRoot(route.workspace), projectId, "private", `${blobRef}.enc`);
  signArtifactFile({ workspace: route.workspace, path, artifactKind: "a4-stage-output" });
  return { refId: relative(route.workspace, path).split(sep).join("/"), sha256: blobRef };
}

/**
 * One stage step: answers, understand, confirm-understanding, explain, propose, build or review. With a producer for the
 * step, AMC's outputs are recorded (and the member's text beside them, when sent); without one, the member's text is.
 */
async function stageStep(route: A4Route, projectId: string, stage: A4Stage, kind: StepRoute): Promise<true> {
  const def = STEP_ROUTES[kind];
  const { body, request } = await readJson(route, STEP_SCHEMAS[kind]);
  const replay = priorReplay(route.store, request, projectId);
  if (replay) return (apiSuccess(route.res, replay), true);
  const producer = producerFor(stage, kind);
  // The output is labelled NO_PRODUCER_REGISTERED, so the generic path serves only a stage whose lane registered none.
  if (def.output !== null && producer === undefined && STAGE_PRODUCERS[stage].length > 0) {
    throw a4Fail(409, "A4_PRODUCER_REGISTERED", `${stage} has registered producers; its lane records ${kind}, not the no-producer path.`);
  }
  const fields = body as { checked?: string[]; content?: string; level?: "novice" | "practitioner" | "expert"; spec?: Record<string, unknown>; parentRevisionNo?: number;
    answers?: Array<{ questionId: string; value?: unknown }>; expectedHeadSeq: number };
  if (fields.checked !== undefined && stage !== "aspire") {
    throw a4Fail(400, "INPUT_INVALID", "These checks belong to the job summary. Open that summary to mark them.");
  }
  if (def.output !== null && producer === undefined && fields.content === undefined) {
    throw a4Fail(400, "INPUT_INVALID", `content: ${stage} has no producer, so ${kind} records what you write.`);
  }
  if (fields.spec !== undefined && Object.hasOwn(fields.spec, "answers")) throw a4Fail(400, "INPUT_INVALID", "Answers are carried by the server; record them through …/answers.");
  if (fields.spec !== undefined) assertNoSecrets(fields.spec, "The specification");
  if (fields.answers !== undefined) assertNoSecrets(fields.answers, "The answers");
  const call = callOf(route, request);
  const principal = livePrincipal(route.store, call);
  const now = Date.now();
  const check = (state: A4ReadinessState) => {
    const project = state.project;
    if (project.stage !== stage) throw a4Fail(409, "A4_STEP_ORDER", `The project is at ${project.stage}, not ${stage}.`);
    const { readiness } = evaluateFor(route.store, state, principal, call, stage, now);
    assertAllowed(readiness, def.action);
    // Build runs again from `built` only when its session never started (assembleBuild.buildRetryAllowed), under the checks above.
    if (def.from !== null && !def.from.includes(project.step) && !(kind === "build" && buildRetryAllowed(route.native, state, principal, route.workspace))) {
      throw a4Fail(409, "A4_STEP_ORDER", `${kind} follows ${def.from.join(" or ")}; the project is at ${project.step}.`);
    }
    // Explain and Propose build on Understand's facts, so they and the confirmation need an Understand of the current answers.
    if ((stage === "aspire" || stage === "assemble") && UNDERSTANDING_STEPS.has(kind)) {
      const { spec, answers } = stageSpecOf(state, stage);
      if (fields.checked?.includes("markets")) {
        const markets = answers.find(answer => answer.questionId === "markets")?.value;
        if (!Array.isArray(markets) || !markets.length) {
          throw a4Fail(400, "INPUT_INVALID", "The country is still open. Name a country or leave it unchecked.");
        }
      }
      if (!understandingCurrent(spec, answers)) {
        throw a4Fail(409, "A4_NOT_READY", "Understand has not run on the current answers; run Understand again, then confirm it.", { reasonCodes: ["UNDERSTANDING_STALE"] });
      }
    }
    if (fields.parentRevisionNo !== undefined && fields.parentRevisionNo !== project.revision_no) {
      throw a4Fail(409, "A4_STALE_HEAD", "The specification was edited from an older revision; reload and merge.", { revisionNo: project.revision_no });
    }
    return readiness;
  };
  // The pre-flight refusal writes the automatic hold under a freeze, as governed() does, before any blob is written.
  refuseOnFreeze(route.store, projectId);
  const checked = loadA4State(route.store, projectId, now);
  check(checked);
  // A stale request is refused before a producer writes workspace files or any blob is sealed (governed() checks again inside).
  if (checked.project.head_seq !== fields.expectedHeadSeq) {
    throw a4Fail(409, "A4_STALE_HEAD", "The project moved; reload and retry.", { headSeq: checked.project.head_seq });
  }
  // A Build producer writes the approved resources and its revision binds them as they then are, so drift since the
  // direction was approved is refused here, before it writes (inside, readiness would refuse Build's own writes).
  if (kind === "build" && producer !== undefined) {
    const approved = checked.revisions.find((row) => row.revision_no === checked.project.revision_no);
    const drifted = approved === undefined ? [] : driftedSlots(route.workspace, flatSlots(JSON.parse(approved.resource_digests_json)), checked.project.agent_id);
    if (drifted.length > 0) throw a4Fail(409, "RESOURCE_DRIFTED", `resources moved since the direction was approved: ${drifted.join(", ")}`, { slots: drifted });
  }
  const produced = producer === undefined ? null : await producer.run({ workspace: route.workspace, state: checked, principal, now, native: route.native,
    ...(fields.level !== undefined ? { level: fields.level } : {}), ...(fields.spec !== undefined ? { spec: fields.spec } : {}) });
  // Anything that refuses the step from here on (the produced specification, a moved head, the transition) puts back
  // what the producer published and removes the output blobs this request sealed; once the transition committed nothing is undone.
  let result: ReturnType<typeof governed>;
  let outputs: Array<{ output: string; label: string; lane: "implementation" | "recommendation"; method: string | null; producer: string | null;
    claimKind?: "self_reported" | "synthetic_example"; refId: string; sha256: string }> | null = null;
  let producedSpec = produced?.spec;
  const sealOutputs = (made: A4ProducerResult["outputs"]): NonNullable<typeof outputs> => [
    ...made.map((entry) => ({ ...entry, producer: producer!.id, ...writeStageOutput(route, projectId, canonicalize(entry.body ?? null)) })),
    ...(def.output !== null && fields.content !== undefined ? [{ output: def.output, lane: "implementation" as const, method: null, producer: null,
      label: producer === undefined ? `${stage} ${def.output} (no producer registered; human-authored)` : `${stage} ${def.output}: the member's own statement (human-authored)`,
      ...writeStageOutput(route, projectId, fields.content) }] : [])
  ];
  const discard = (): void => {
    produced?.rollback?.();
    for (const entry of outputs ?? []) for (const path of [entry.refId, `${entry.refId}.sig`]) rmSync(join(route.workspace, path), { force: true });
  };
  try {
    // A producer's spec carries the members' free text inline (the brief, the hypotheses, the reflection): scanned as sent text is.
    if (produced?.spec !== undefined) assertNoSecrets(compactSpec(stage, produced.spec).spec, "The produced specification");
    if (produced?.publish === undefined) outputs = sealOutputs(produced?.outputs ?? []);
    result = governed(route.store, projectId, principal, { expectedHeadSeq: fields.expectedHeadSeq, request,
      ...(produced?.response === undefined ? {} : { response: produced.response }) }, (ts, load) => {
      const state = load(now);
      const readiness = check(state);
      // Staged writes are published only now, once (a moved head rebuilds this body on the bytes already published).
      if (outputs === null) {
        const published = produced!.publish!();
        producedSpec = published.spec;
        outputs = sealOutputs(published.outputs);
      }
      const project = state.project;
      const specs: A4ChangeSpec[] = [];
      const { spec, answers } = stageSpecOf(state, stage);
      if (kind === "answers") {
        const revisionNo = project.revision_no + 1;
        const bank = STAGE_QUESTIONS[stage];
        const merged = new Map(answers.map((answer) => [answer.questionId, answer]));
        for (const answer of fields.answers!) {
          if (bank.length > 0 && !bank.some((question) => question.id === answer.questionId)) throw a4Fail(400, "A4_UNKNOWN_QUESTION", `no question ${answer.questionId} at ${stage}`);
          merged.set(answer.questionId, { questionId: answer.questionId, value: answer.value ?? null, source: "user", answeredAtRevision: revisionNo, dependencyDigest: "" });
        }
        if (stage === "aspire") checkIndustryBinding(state, new Map([...merged].map(([key, answer]) => [key, answer.value])));
        // dependencyDigest = sha256(canonical answers of dependsOn), recomputed for the answers given now (design §9.2).
        for (const answer of fields.answers!) {
          const dependsOn = bank.find((question) => question.id === answer.questionId)?.dependsOn ?? [];
          merged.set(answer.questionId, { ...merged.get(answer.questionId)!,
            dependencyDigest: sha256Hex(canonicalize(dependsOn.map((id) => [id, merged.get(id)?.value ?? null]))) });
        }
        specs.push(revisionSpec(route.workspace, state, stage, { ...spec, answers: [...merged.values()].sort((a, b) => a.questionId.localeCompare(b.questionId)) },
          principal.key, ts));
      }
      if (kind === "propose" && producer === undefined) specs.push(revisionSpec(route.workspace, state, stage, { ...fields.spec, answers }, principal.key, ts));
      if (producedSpec !== undefined) specs.push(revisionSpec(route.workspace, state, stage, producedSpec, principal.key, ts));
      // A revision recorded here comes first, so the outputs and the step land on it.
      const revisionNo = project.revision_no + (specs.length > 0 ? 1 : 0);
      const refs = [...outputs.map((entry) => ({ refKind: "stage_output" as const, refId: entry.refId, sha256: entry.sha256, lane: entry.lane, method: entry.method,
        label: entry.label, claimKind: "claimKind" in entry && entry.claimKind === "synthetic_example" ? "synthetic_example" as const : "self_reported" as const,
        note: { output: entry.output, producer: entry.producer } })),
      ...(produced?.refs ?? []).map((ref) => ({ ...ref, lane: "implementation" as const, method: null, claimKind: "self_reported" as const,
        note: { ...ref.note, producer: producer!.id } }))];
      for (const entry of refs) {
        specs.push({ kind: "EVIDENCE_REF", stage, payload: { ...entry.note, refKind: entry.refKind, refId: entry.refId, sha256: entry.sha256, lane: entry.lane,
          claimKind: entry.claimKind },
          sideRows: [{ table: "a4_evidence_refs", values: { project_id: projectId, seq: project.head_seq + 1 + specs.length, revision_no: revisionNo, stage,
            lane: entry.lane, ref_kind: entry.refKind, ref_id: entry.refId, sha256: entry.sha256, claim_kind: entry.claimKind, trust_tier: null,
            method: entry.method, label: entry.label, actor_key: principal.key, ts } }] });
      }
      if (def.to !== null && def.to !== project.step) {
        // A hypothesis observation is the PMF evidence of a later stage, never this review's observation.
        const hypothesisRefs = new Set(state.chain.filter((link) => link.kind === "EVIDENCE_REF" && link.body.hypothesisId !== undefined)
          .map((link) => `${String(link.body.refId)}:${String(link.body.sha256)}`));
        const observed = state.refs.some((ref) => ref.revisionNo === revisionNo && ref.lane === "observed" && !hypothesisRefs.has(`${ref.refId}:${ref.sha256}`));
        const notEvaluated = producer === undefined ? [NO_PRODUCER] : [...(produced?.notEvaluated ?? [])];
        // A producer that ran and named no reason still observed nothing: never labelled as if none were registered.
        if (notEvaluated.length === 0) notEvaluated.push("NO_OBSERVED_REF");
        specs.push({ kind: "STEP", stage, payload: { ...(produced?.record ?? {}), from: project.step, to: def.to, claimKind: "self_reported", producer: producer?.id ?? null,
          ...(def.output !== null && producer === undefined ? { reasonCodes: [NO_PRODUCER] } : {}),
          ...(fields.level !== undefined ? { level: fields.level } : {}),
          ...(fields.checked !== undefined ? { checked: fields.checked } : {}),
          // `reviewed` needs an observed ref or an explicit not_evaluated output with its reason (design §9.1).
          ...(kind === "review" ? { observed: observed ? "present" : { status: "not_evaluated", reasonCodes: notEvaluated } } : {}) },
          head: { step: def.to } });
      }
      if (specs.length === 0) throw a4Fail(409, "A4_STEP_ORDER", "Nothing to record.");
      return { readiness, specs };
    });
  } catch (error) {
    discard();
    throw error;
  }
  // A replay recorded an earlier run of this request: what this run wrote over it is put back too.
  if (result.replay) discard();
  const after = result.replay || produced?.afterCommit === undefined ? {} : await produced.afterCommit();
  apiSuccess(route.res, mutationResult(result, { ...(produced?.response ?? {}), ...after }), 201);
  return true;
}

/**
 * The executor runs after the response, outside the project lock, on its own store (design §6.5). The attempt is marked
 * pending before the event loop turns, so nothing in this process reads it as lost while it runs. Once the promise
 * settles, an attempt still running (a store that would not open, an outcome that could not be written) reads as lost
 * in readiness (PROCESS_LOST), and retry settles it as process_lost.
 */
function runEffectAfterResponse(workspace: string, projectId: string, attemptId: string): void {
  pendingExecutors.add(attemptId);
  setImmediate(() => {
    void (async () => {
      const store = openA4Store(workspace);
      try {
        await runA4Effect(store, projectId, attemptId);
      } finally {
        store.close();
      }
    })().catch(() => undefined).finally(() => pendingExecutors.delete(attemptId));
  });
}

/**
 * Runs an attempt `complete` or retry started: an inline effect here, awaited on the request's store, whose delivery
 * (a lease token) this response answers once; a failure is the effect's own code (409, or 423 for a locked vault) naming
 * the attempt, though the consumption it follows stays recorded. Any other effect runs after the response.
 */
async function runEffect(route: A4Route, projectId: string, attemptId: string): Promise<Record<string, unknown>> {
  const started = route.store.readChain(projectId).find((link) => link.kind === "EFFECT_STARTED" && link.body.effectId === attemptId);
  const effect = String(started?.body.effect);
  if (!inlineEffect(effect)) {
    runEffectAfterResponse(route.workspace, projectId, attemptId);
    return {};
  }
  pendingExecutors.add(attemptId);
  let settled: Awaited<ReturnType<typeof runA4Effect>>;
  try {
    settled = await runA4Effect(route.store, projectId, attemptId, livePrincipal(route.store, callOf(route)));
  } finally {
    pendingExecutors.delete(attemptId);
  }
  if (!settled.replay && settled.kind === "EFFECT_FINISHED") return { attemptId, effect: { status: "finished", seq: settled.seq }, ...settled.deliver };
  throw effectFailure(projectId, started, attemptId,
    settled.replay ? "EFFECT_NOT_SETTLED" : String(route.store.readChain(projectId).find((link) => link.seq === settled.seq)?.body.error ?? "EFFECT_FAILED"));
}

/** An inline effect's failure as its request answers it: its own code (423 for a locked vault, else 409) and the retry route. */
function effectFailure(projectId: string, started: A4ChainLink | undefined, attemptId: string, error: string): Error {
  const effect = String(started?.body.effect);
  const code = /^[A-Z][A-Z0-9_]{2,63}/.exec(error)?.[0] ?? "EFFECT_FAILED";
  return a4Fail(code === "A4_VAULT_LOCKED" ? 423 : 409, code, `The ${effect} effect failed after the gate was consumed: ${error}`,
    { attemptId, retry: `POST /api/v1/a4/projects/${projectId}/stages/${String(started?.body.stage)}/effects/${effect}/retry` });
}

/**
 * What a replay of a request that started an inline effect's attempt answers, from the chain and never from a delivery
 * claim: once that attempt finished, its stored answer with token null (TOKEN_ALREADY_DELIVERED); a failed attempt, its
 * failure as the request answered it; one not settled yet, 409 EFFECT_NOT_SETTLED. Any other replay answers as stored.
 */
function attemptReplay(route: A4Route, projectId: string, replay: Record<string, unknown>): Record<string, unknown> {
  const attemptId = replay.attemptId;
  if (typeof attemptId !== "string") return replay;
  const chain = route.store.readChain(projectId);
  const started = chain.find((link) => link.kind === "EFFECT_STARTED" && link.body.effectId === attemptId);
  if (started === undefined || !inlineEffect(String(started.body.effect))) return replay;
  const outcome = chain.find((link) => (link.kind === "EFFECT_FINISHED" || link.kind === "EFFECT_FAILED") && link.body.effectId === attemptId);
  if (outcome?.kind === "EFFECT_FINISHED") return { ...replay, effect: { status: "finished", seq: outcome.seq }, token: null, reasonCode: "TOKEN_ALREADY_DELIVERED" };
  throw effectFailure(projectId, started, attemptId, outcome === undefined ? "EFFECT_NOT_SETTLED" : String(outcome.body.error ?? "EFFECT_FAILED"));
}

/**
 * `complete` (design §6.5; POST …/releases runs it on Activate's direction gate): consumes the gate and runs the effect
 * it starts, an inline one before answering (runEffect). A replay answers the attempt's outcome (attemptReplay).
 */
export async function completeAndRun(route: A4Route, projectId: string, stage: A4Stage, body: { gateId: string; expectedHeadSeq: number },
  request: A4RequestKey | undefined): Promise<true> {
  const replay = priorReplay(route.store, request, projectId);
  if (replay) return (apiSuccess(route.res, attemptReplay(route, projectId, replay)), true);
  // complete evaluates integrity in full (verifyA4Chain), as GET and verify do (design §7); the effect comes from the chain.
  const started = completeStage(route.store, projectId, { ...callOf(route, request, true), stage, gateId: body.gateId, expectedHeadSeq: body.expectedHeadSeq });
  if (started.result.replay) return (apiSuccess(route.res, attemptReplay(route, projectId, mutationResult(started.result))), true);
  const ran = started.attemptId === null ? {} : { attemptId: started.attemptId, ...await runEffect(route, projectId, started.attemptId) };
  apiSuccess(route.res, mutationResult(started.result, ran));
  return true;
}

const gateIdSchema = z.string().regex(/^a4gate_[0-9a-f]{32}$/);
const decideSchema = z.strictObject({ reason: reasonSchema, expectedRequestDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  expectedReadinessBindingDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(), expectedGateSeq: headSeqSchema, clientRequestId: clientRequestIdSchema });
const changesSchema = z.strictObject({ reason: reasonSchema, expectedGateSeq: headSeqSchema, clientRequestId: clientRequestIdSchema,
  findings: z.array(z.strictObject({ severity: z.enum(["info", "low", "medium", "high", "critical"]), message: z.string().trim().min(1).max(2000) })).max(100).default([]) });
const completeSchema = z.strictObject({ ...base, gateId: gateIdSchema });
const observeSchema = z.strictObject({ ...base, verdict: z.enum(["observed", "refuted"]),
  evidenceRef: z.strictObject({ refId: z.string().min(1).max(512), sha256: z.string().regex(/^[0-9a-f]{64}$/) }) });

async function respond(route: A4Route, projectId: string, request: A4RequestKey | undefined, write: () => A4TransitionResult,
  status = 200, extra: (result: A4TransitionResult) => Record<string, unknown> = () => ({})): Promise<true> {
  const replay = priorReplay(route.store, request, projectId);
  if (replay) apiSuccess(route.res, replay);
  else {
    const result = write();
    apiSuccess(route.res, mutationResult(result, extra(result)), status);
  }
  return true;
}

/**
 * POST …/hypotheses/:id/observe (design §10.1): the only path out of `proposed`, once the project has left Aspire
 * (nothing in Aspire is observed). The ref must be a runtime-written (OBSERVED) ledger row of the declared evidence
 * source, inside the hypothesis window; the human verdict is signed beside it as a separate, self_reported statement
 * and never merged with the observed value.
 */
async function observeHypothesis(route: A4Route, projectId: string, hypothesisId: string): Promise<true> {
  const principal = requirePrincipal(route);
  const { body, request } = await readJson(route, observeSchema);
  return respond(route, projectId, request, () => {
    const state = precheck(route, projectId, "observeHypothesis", body.expectedHeadSeq);
    if (state.project.stage === "aspire") throw a4Fail(409, "A4_STEP_ORDER", "Hypotheses are observed after Aspire; the project is still at Aspire.");
    const { spec } = stageSpecOf(state, "aspire");
    const hypothesis = previousHypotheses(spec).find((entry) => entry.id === hypothesisId);
    if (hypothesis === undefined) throw a4Fail(404, "A4_HYPOTHESIS_NOT_FOUND", `no hypothesis ${hypothesisId} in the Aspire brief`);
    // The ref binds this hypothesis's content: an older observation of another statement under the same id does not count.
    const hypothesisDigest = hypothesisDigestOf(hypothesis);
    if (state.chain.some((link) => link.kind === "EVIDENCE_REF" && link.body.hypothesisId === hypothesisId && link.body.hypothesisDigest === hypothesisDigest)) {
      throw a4Fail(409, "A4_HYPOTHESIS_OBSERVED", "This hypothesis already left proposed.");
    }
    const event = route.store.ledger.getEventById(body.evidenceRef.refId);
    if (!event) throw a4Fail(409, "EVIDENCE_REF_DANGLING", `no ledger row ${body.evidenceRef.refId}`);
    const meta = eventMeta(event);
    if (!OBSERVED_TIERS.has(effectiveTrustTier(event, readerTrustFor(route.workspace)) ?? "")) {
      throw a4Fail(409, "HYPOTHESIS_NOT_OBSERVED", "Only a row the runtime wrote (OBSERVED) can observe a hypothesis.");
    }
    const source = hypothesis.evidenceSource;
    if (![event.event_type, meta.auditType, meta.eventType].includes(source.eventType)
      || ![meta.metricKey, meta.metric, meta.metricId, meta.kpiId].includes(source.metric)) {
      throw a4Fail(400, "HYPOTHESIS_SOURCE_MISMATCH", `the ref is not a ${source.eventType} row for ${source.metric}`);
    }
    if (event.ts < Date.parse(hypothesis.window.from) || event.ts > Date.parse(hypothesis.window.to)) {
      throw a4Fail(409, "HYPOTHESIS_OUTSIDE_WINDOW", "The row lies outside the hypothesis window.");
    }
    // Nor before the first revision that carried this exact hypothesis: a prediction written after its evidence observes nothing.
    const proposedTs = state.revisions.find((row) => row.stage === "aspire"
      && previousHypotheses(JSON.parse(row.spec_json) as Record<string, unknown>).some((entry) => hypothesisDigestOf(entry) === hypothesisDigest))?.ts;
    if (proposedTs === undefined || event.ts < proposedTs) throw a4Fail(409, "HYPOTHESIS_OUTSIDE_WINDOW", "The row was written before the hypothesis was proposed.");
    return route.store.addEvidenceRef(projectId, { actor: principal, refKind: "ledger_event", refId: body.evidenceRef.refId, sha256: body.evidenceRef.sha256,
      claimKind: "observed", method: "runtime_observation", label: `hypothesis ${hypothesisId}: observed outcome`, column: "implementation",
      expectedHeadSeq: body.expectedHeadSeq, request,
      // The observed value is the row's own, copied as recorded (null when it carries none); the verdict stays apart.
      note: { hypothesisId, hypothesisDigest, observedOutcome: ["number", "string", "boolean"].includes(typeof meta.value) ? meta.value : null,
        verdict: { outcome: body.verdict, by: principal.key, username: principal.username, claimKind: "self_reported" } } });
  }, 201);
}

/** Stage, gate, effect and hypothesis POSTs. Returns false when none matches. */
export async function handleA4StageRoute(route: A4Route, projectId: string, tail: string): Promise<boolean> {
  if (route.method !== "POST") return false;
  if (tail === "/stages/adapt/storage") return (await import("./a4PlanStorage.js")).handlePlanStorage(route, projectId);
  if (await handleAssembleRoute(route, projectId, tail) || await handleAdaptRoute(route, projectId, tail) || await handleMechanicRoute(route, projectId, tail)) return true;
  const { store } = route;
  const step = /^\/stages\/([a-z]+)\/(answers|understand|confirm-understanding|explain|propose|build|review)$/.exec(tail);
  if (step !== null) return stageStep(route, projectId, stageInput(step[1]), step[2] as StepRoute);
  const gateRequest = /^\/stages\/([a-z]+)\/gates\/(direction|completion)\/request$/.exec(tail);
  if (gateRequest !== null) {
    const stage = stageInput(gateRequest[1]);
    const gate = gateRequest[2] as "direction" | "completion";
    const { body, request } = await readJson(route, z.strictObject(base));
    const replay = priorReplay(store, request, projectId);
    if (replay) { apiSuccess(route.res, replay); return true; }
    const attempt = await requestGateAsync(store, projectId, { ...callOf(route, request), stage, gate, expectedHeadSeq: body.expectedHeadSeq }, gateRequestActor(route));
    const result = attempt.result;
    attempt.assertCurrent();
    const head = store.readHead(projectId);
    if (!result.replay && head) auditA4(route.workspace, { type: "A4_GATE_OPENED", agentId: head.agent_id, projectId, username: requirePrincipal(route).username,
      summary: `A4 ${stage}.${gate} gate opened on ${head.name}`, details: { stage, gate, seq: result.seq } });
    attempt.assertCurrent();
    apiSuccess(route.res, mutationResult(result), 201); return true;
  }
  const decision = /^\/gates\/(a4gate_[0-9a-f]{32})\/(approve|deny|request-changes)$/.exec(tail);
  if (decision !== null) {
    const gateId = decision[1]!;
    if (decision[2] === "request-changes") {
      const { body, request } = await readJson(route, changesSchema);
      return respond(route, projectId, request, () => {
        // The gate's own seq, derived by the server from its GATE_REQUESTED row (a head seq never passes for it).
        const state = loadA4State(store, projectId, Date.now());
        const row = gateRowOf(state, gateId);
        const requested = state.chain.find((link) => link.kind === "GATE_REQUESTED" && link.body.gateId === row.gate_id)?.seq;
        if (requested !== body.expectedGateSeq) throw a4Fail(409, "A4_GATE_SEQ_MISMATCH", `the gate was requested at seq ${String(requested)}`, { gateSeq: requested ?? null });
        return requestChanges(store, projectId, { ...callOf(route, request), gateId, reason: body.reason, findings: body.findings,
          expectedHeadSeq: state.project.head_seq });
      });
    }
    const { body, request } = await readJson(route, decideSchema);
    const verdict = decision[2] as "approve" | "deny";
    // A DENY of the deployment approval owes the staging lease's revocation: refused while it could not be signed, and
    // answered 409 LEASE_REVOKE_FAILED (the DENY stands) while a lease it owes stays live; a replay of the request retries it.
    if (verdict === "deny" && priorReplay(store, request, projectId) !== null) revokeStagingAfterDeny(store, projectId, gateId);
    let revoked: Record<string, unknown> = {};
    return respond(route, projectId, request, () => {
      if (verdict === "deny") assertStagingRevocable(store, projectId, gateId);
      const result = recordDecision(store, projectId, { ...callOf(route, request), gateId, decision: verdict, reason: body.reason,
        expectedRequestDigestSha256: body.expectedRequestDigestSha256, expectedGateSeq: body.expectedGateSeq,
        ...(body.expectedReadinessBindingDigest === undefined ? {} : { expectedReadinessBindingDigest: body.expectedReadinessBindingDigest }) });
      const head = store.readHead(projectId);
      if (!result.replay && head) auditA4(route.workspace, { type: "A4_GATE_DECIDED", agentId: head.agent_id, projectId, username: requirePrincipal(route).username,
        summary: `A4 gate ${verdict === "approve" ? "approved" : "denied"} on ${head.name}`, details: { gateId, decision: verdict, seq: result.seq } });
      // A DENY recorded on an unconsumed Activate completion gate revokes the release's staging lease (design §6.4 step 7).
      if (verdict === "deny") revoked = revokeStagingAfterDeny(store, projectId, gateId);
      return result;
    }, 201, () => revoked);
  }
  const complete = /^\/stages\/([a-z]+)\/complete$/.exec(tail);
  if (complete !== null) {
    const stage = stageInput(complete[1]);
    const { body, request } = await readJson(route, completeSchema);
    return completeAndRun(route, projectId, stage, body, request);
  }
  const effect = /^\/stages\/([a-z]+)\/effects\/([a-z0-9_.-]{1,128})\/(open|retry)$/.exec(tail);
  if (effect !== null) {
    const stage = stageInput(effect[1]);
    const effectId = effect[2]!;
    if (effect[3] === "open") {
      const { body, request } = await readJson(route, z.strictObject({ ...base, gateId: gateIdSchema,
        expectedRegistrySha256: z.string().regex(/^[a-f0-9]{64}$/).optional() }));
      return respond(route, projectId, request, () => openEffectGate(store, projectId, { ...callOf(route, request), stage, effectId, gateId: body.gateId,
        expectedRegistrySha256: body.expectedRegistrySha256, expectedHeadSeq: body.expectedHeadSeq }), 201);
    }
    const { body, request } = await readJson(route, z.strictObject({ ...base, attemptId: z.string().regex(/^a4e_[0-9a-f]{32}$/) }));
    const replay = priorReplay(store, request, projectId);
    if (replay) return (apiSuccess(route.res, attemptReplay(route, projectId, replay)), true);
    const started = store.readChain(projectId).find((link) => link.kind === "EFFECT_STARTED" && link.body.effectId === body.attemptId);
    if (started?.body.effect !== effectId) throw a4Fail(404, "A4_EFFECT_NOT_FOUND", `no attempt ${body.attemptId} of effect ${effectId}`);
    await reconcileForRetry(store, projectId, body.attemptId);
    const retried = retryEffect(store, projectId, { ...callOf(route, request), attemptId: body.attemptId, expectedHeadSeq: body.expectedHeadSeq });
    if (retried.result.replay) return (apiSuccess(route.res, attemptReplay(route, projectId, mutationResult(retried.result))), true);
    apiSuccess(route.res, mutationResult(retried.result, { attemptId: retried.attemptId, ...await runEffect(route, projectId, retried.attemptId) }), 201);
    return true;
  }
  const observe = /^\/hypotheses\/([A-Za-z0-9_.-]{1,128})\/observe$/.exec(tail);
  if (observe !== null) return observeHypothesis(route, projectId, observe[1]!);
  return false;
}
