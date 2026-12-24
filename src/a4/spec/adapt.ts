/**
 * Adapt's question bank, spec helpers and readiness items (P1-61 slice A, the plan; design §9.2, §10.3, §7 items 9–10).
 * Understand carries Aspire's `markets` and `stations` as `carried` answers; a carried answer that no longer equals
 * Aspire's re-asks every question that depends on it, and the last compile's missing facts name the questions that
 * resolve them. The nine compiler facts are asked here; an empty or "unknown" answer stays unknown (null), never guessed.
 * The item builders are pure: they read the newest Adapt revision, the chain and the live facts, never a file, and
 * nothing here computes a maturity level. The producers live in src/a4/stages/adapt.ts; the plan work in adaptPolicy.ts.
 */
import type { CompiledPlan, PlanDiff } from "../../catalog/compiler/types.js";
import { digestOf } from "../../catalog/digest.js";
import { defaultCatalogRoot, parseWith, parseYaml } from "../../catalog/loader.js";
import { vocabularySchema, type CatalogIssue } from "../../catalog/schema.js";
import type { CatalogLockfile } from "../../catalog/lockfile.js";
import { A4_STEPS } from "../../contracts/v1/a4Project.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STATIONS } from "../../domains/stations.js";
import {
  gateStatus, isRegulated, latestGate, LIFECYCLE_BRIDGE, pendingReviews, PLAN_ACTIVATION_DEFERRED, proposeNextAction, readinessItemBuilders, type A4ReadinessItem,
  type A4ReadinessQuery,
  type A4ReadinessState
} from "../a4Readiness.js";
import type { A4Producer } from "../a4RouterStages.js";
import { flatSlots, gatePolicyOf, type A4Answer, type A4Question, type A4Step } from "../a4Schema.js";
import { LIFECYCLE_SEAM_KEY } from "./assemble.js";
import { memoryPolicyFields } from "../adaptMemoryPolicy.js";
import { regimeFloorWords } from "../../ops/retention/regimeRetention.js";
import { answersDigestOf, answerValues, askGapCodes, askGaps, carriedGaps, carriedValuesOf, listValue, type CarryingAnswerGaps, stageSpecOf, textValue, understandingCurrent } from "./aspire.js";

const question = (id: string, prompt: string, kind: A4Question["kind"], required: boolean, dependsOn: string[] = []): A4Question =>
  ({ id, stage: "adapt", prompt, dependsOn, required, kind });

/** Aspire answers Adapt carries (Understand records them `source: "carried"`); they are changed only at Aspire. */
export const CARRIED = ["markets", "stations"] as const;
/** The compiler's closed fact set (src/catalog/compiler/types.ts) and whether each takes a list or one term. */
export const FACTS = {
  stations: "list", primaryStation: "single", domains: "list", jurisdictions: "list", roles: "list", entityTypes: "list", riskClass: "single",
  useCases: "list", dataClasses: "list"
} as const;
export type AdaptFact = keyof typeof FACTS;

/** The Adapt question bank (design §10.3 Ask). Personal context waits for a blob-backed answer route (the answers route stores text inline). */
export const QUESTIONS: A4Question[] = [
  question("markets", "Markets, carried from Aspire (change them there: reopen Aspire).", "fact", false),
  question("stations", "Stations, carried from Aspire (change them there: reopen Aspire).", "fact", false),
  question("audiences", "Who will use the agent or be affected by it, by type? One audience per line.", "list", true),
  question("workflows", "Which workflows will it take part in? One per line.", "list", false),
  question("preferences", "Preferences for tone, format or behaviour, in your words.", "text", false),
  question("languages", "Which languages must it work in? One per line.", "list", true),
  question("accessibility", "Which accessibility needs must it meet? One per line; leave empty when none are stated.", "list", false),
  question("jurisdictions", "Jurisdictions it operates in, as catalog terms (for example US). One per line; leave empty to use the markets carried from Aspire, or write unknown.",
    "fact", false, ["markets"]),
  question("primaryStation", "Primary station: one of the carried stations. Leave empty when unknown.", "fact", false, ["stations"]),
  question("domains", "Sector domains, as catalog terms. One per line; leave empty when unknown.", "fact", false, ["stations"]),
  // `markets` too: an empty jurisdictions answer takes the carried markets (factAnswer), so a markets change re-asks these.
  question("roles", "Your role under the regulations (provider, deployer, distributor or vendor). One per line; leave empty when unknown.", "fact", false,
    ["jurisdictions", "markets"]),
  question("entityTypes", "Entity types, as catalog terms (for example hipaa_covered_entity). One per line; leave empty when unknown.", "fact", false,
    ["jurisdictions", "markets", "stations"]),
  question("riskClass", "Risk class under the regulations that apply, as one catalog term. Leave empty when unknown.", "fact", false, ["jurisdictions", "markets"]),
  question("useCases", "Activities (use cases), as catalog terms. One per line; leave empty when unknown.", "fact", false, ["stations"]),
  question("excludedUses", "Uses it must never be put to. One per line.", "list", false),
  question("dataClasses", "Data classes it handles, as catalog terms. One per line; leave empty when unknown.", "fact", false),
  question("dataResidency", "Where must the data stay (residency)? In your words.", "text", false),
  question("dataRetention", "How long is data kept (retention)? In your words.", "text", false),
  question("processors", "Third parties that process the data. One per line.", "list", false),
  question("deploymentNeeds", "Deployment needs (environments, availability, integrations), in your words.", "text", false),
  // The memory policy (slice B): an empty answer takes the stated default, labelled `default` in the policy.
  question("memoryPrivacyClass", "Privacy class of what the agent may remember: public, internal or restricted. Leave empty for restricted.", "text", false),
  question("memoryRetentionDays", "How many days may a remembered item be kept? A whole number from 1 to 3650; leave empty for 90.", "text", false),
  question("memoryReviewDays", "After how many days must a remembered item be reviewed? A whole number up to the retention; leave empty for 30.", "text", false),
  question("memoryConsumers", "Which AMC consumers may read the agent's memory (score, recommendation, fixer, studio)? One per line; leave empty for all four.", "list", false),
  // Permissions (slice B): accepted only when a project owner's revision records exactly the digest Understand listed.
  question("acceptWidenings", "Project owner only: to accept the permission widenings Understand listed (the Permissions card shows them), enter their digest exactly. Leave empty to refuse them.",
    "text", false)
];

export const ADAPT_SPEC_SCHEMA = "amc.a4-adapt-spec/v1";
export const ADAPT_CLAIM_BOUNDARY = "Applicability is compiled from declared facts and an experimental catalog; an expert has not reviewed it.";
/** catalog/README.md lines 8-10, verbatim (D-08). Adapt never composes an "experimental" sentence of its own. */
export const CATALOG_EXPERIMENTAL_NOTICE = "Every record here is `experimental`. An agent drafted it. Some source documents have been checked and others still need checking. No named expert has approved these records or completed a legal review.";
export const ACTIVATE_PLAN_EFFECT_ID = "a4.adapt.activate_plan";
/** The native task lease (P1-67): a Studio workspace-tools task started after activation runs under one. */
export const NATIVE_LEASE_KEY = "P1-67";
/**
 * The run lease (P1-79): a CLI agent run, an SDK native client session, an ACP session or an in-process openAgentSession
 * given none, with workspace tools, mints its own; its delegated children inherit it.
 */
export const RUN_LEASE_KEY = "P1-79";

const load = () => import("../stages/adapt.js");
/** Adapt's producers; the router records their outputs instead of the no-producer path (src/a4/a4RouterStages.ts). */
export const PRODUCERS: readonly A4Producer[] = (["understand", "explain", "propose", "build", "review"] as const)
  .map((step) => ({ id: `adapt.${step}`, step, run: async (ctx) => (await load()).produceAdapt(step, ctx) }));

/** The newest Adapt revision's spec and answers. */
export function adaptSpecOf(state: Pick<A4ReadinessState, "revisions">): ReturnType<typeof stageSpecOf> {
  return stageSpecOf(state, "adapt");
}

/** The Aspire answers Adapt carries, as the newest Aspire revision records them (absent ones are left out). */
export function carriedValues(state: Pick<A4ReadinessState, "revisions">): Map<string, unknown> {
  return carriedValuesOf(state, CARRIED);
}

/** The catalog vocabulary list each fact asked here takes its terms from (src/catalog/predicate.ts FACT_TERMS). */
const VOCABULARY_OF = { jurisdictions: "jurisdictions", domains: "domains", roles: "roles", entityTypes: "entityTypes", riskClass: "riskClasses",
  useCases: "useCases", dataClasses: "dataClasses" } as const;
let vocabularyCache: Record<keyof typeof VOCABULARY_OF, string[]> | null | undefined;
/**
 * The terms the shipped catalog knows for each fact Adapt asks (catalog/vocabulary.yaml), so a member picks from a list
 * instead of guessing; null when the file does not read (then only the term shape is checked). A term outside the list
 * matches no catalog record, so it is refused rather than silently compiling to nothing.
 */
export function catalogTerms(): Record<keyof typeof VOCABULARY_OF, string[]> | null {
  if (vocabularyCache !== undefined) return vocabularyCache;
  try {
    const issues: CatalogIssue[] = [];
    const vocabulary = parseWith(vocabularySchema, parseYaml(readFileSync(join(defaultCatalogRoot(), "vocabulary.yaml"), "utf8"), "vocabulary.yaml", issues), "vocabulary.yaml", issues);
    vocabularyCache = vocabulary === null ? null
      : Object.fromEntries(Object.entries(VOCABULARY_OF).map(([fact, list]) => [fact, [...vocabulary[list]]])) as Record<keyof typeof VOCABULARY_OF, string[]>;
  } catch {
    vocabularyCache = null;
  }
  return vocabularyCache;
}

const TERM = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_TERMS = 64;
const unknown = (entry: string): boolean => entry.toLowerCase() === "unknown";
const acceptsNone = (fact: AdaptFact): boolean => ["domains", "entityTypes", "useCases", "dataClasses"].includes(fact);
/** Only an explicit lone "none" asserts an empty set. Blank answers still mean unknown. */
export function factList(value: unknown, fact?: AdaptFact): string[] | null {
  const raw = listValue(value);
  if (raw.length === 1 && raw[0] === "none" && (fact === undefined || acceptsNone(fact))) return [];
  const entries = raw.filter((entry) => !unknown(entry));
  return entries.length === 0 ? null : [...new Set(entries)];
}
/** A one-term fact, or null (unknown). */
export function factTerm(value: unknown): string | null {
  const text = textValue(value);
  return text === null || unknown(text) ? null : text;
}
/** A fact's answer by question id; `jurisdictions` falls back to the carried markets (the same member's assertion at Aspire). */
export function factAnswer(answers: readonly A4Answer[], fact: AdaptFact): A4Answer | undefined {
  const byId = new Map(answers.map((answer) => [answer.questionId, answer]));
  // An explicit "unknown" is an answer; only an empty one falls back.
  if (fact === "jurisdictions" && listValue(byId.get("jurisdictions")?.value).length === 0) return byId.get("markets");
  return byId.get(fact);
}

/**
 * Required questions with no answer, answered ones whose dependencies changed since, answers that are not one of their
 * question's values (a fact is catalog terms; the primary station one of the carried stations), and carried answers that
 * are missing or no longer Aspire's (fail closed: re-carry at Understand).
 */
export function answerGaps(answers: readonly A4Answer[], carried: ReadonlyMap<string, unknown>): CarryingAnswerGaps {
  const values = answerValues(answers);
  const { missing, stale } = askGaps(QUESTIONS, answers);
  const invalid: string[] = (Object.keys(FACTS) as AdaptFact[]).filter((fact) => {
    const value = factAnswer(answers, fact)?.value;
    const raw = listValue(value);
    if (raw.includes("none")) return !acceptsNone(fact) || raw.length !== 1 || (Array.isArray(value) && value.length !== 1);
    const terms = FACTS[fact] === "list" ? factList(value, fact) ?? [] : [factTerm(value)].filter((term): term is string => term !== null);
    if (terms.length > MAX_TERMS || terms.some((term) => !TERM.test(term))) return true;
    // A term the member typed for this fact must be one the catalog knows (a jurisdiction carried from Aspire's markets is
    // not checked here: it is changed at Aspire).
    const known = fact in VOCABULARY_OF && factAnswer(answers, fact)?.questionId === fact ? catalogTerms()?.[fact as keyof typeof VOCABULARY_OF] : undefined;
    if (known !== undefined && terms.some((term) => !known.includes(term))) return true;
    if (fact === "stations") return terms.some((term) => !(STATIONS as readonly string[]).includes(term));
    return fact === "primaryStation" && terms.length > 0 && !(factList(values.get("stations"), "stations") ?? []).includes(terms[0]!);
  });
  invalid.push(...memoryPolicyFields(values).invalid);
  const accept = textValue(values.get("acceptWidenings"));
  if (accept !== null && !/^[0-9a-f]{64}$/.test(accept)) invalid.push("acceptWidenings");
  return { missing, stale, invalid, carried: carriedGaps(CARRIED, answers, carried) };
}

/**
 * The `plan.lockDigest` digest of a catalog lock: digestOf the lock without `generatedBy` (the AMC version that built it),
 * which verifyCatalogLock ignores as informational, so an AMC upgrade with an unchanged catalog moves nothing.
 */
export const lockDigestOf = (lock: CatalogLockfile): string => digestOf({ ...lock, generatedBy: null });

/** Whether `spec` is the proposal Propose built for exactly these answers. */
export const proposedFor = (spec: Record<string, unknown>, answers: readonly A4Answer[]): boolean =>
  spec.schema === ADAPT_SPEC_SCHEMA && spec.answersDigest === answersDigestOf(answers);

/** What Understand recorded for these answers: the compiled plan, or the compile refusal's code. */
export interface AdaptUnderstanding {
  readonly answersDigest: string;
  readonly facts: {
    readonly plan: CompiledPlan | null;
    readonly compileError: { code: string; message: string } | null;
    readonly followUps: readonly string[];
    readonly configs: Readonly<Record<string, { state: string; reason: string | null }>> | null;
    readonly clocks: ReadonlyArray<{ clockId: string; status: string; jurisdictionDeclared: string }>;
  } & Record<string, unknown>;
}
export const understandingOf = (spec: Record<string, unknown>): AdaptUnderstanding | null =>
  (spec.understanding ?? null) as AdaptUnderstanding | null;
/** The proposal's plan (Propose freezes Understand's), or null. */
export const proposedPlan = (spec: Record<string, unknown>): CompiledPlan | null => (spec.plan ?? null) as CompiledPlan | null;
/** The plan for these answers: the proposal's when it was made for them, else Understand's when that is current; null otherwise. */
export function currentPlan(spec: Record<string, unknown>, answers: readonly A4Answer[]): CompiledPlan | null {
  if (proposedFor(spec, answers)) return proposedPlan(spec);
  return understandingCurrent(spec, answers) ? understandingOf(spec)?.facts.plan ?? null : null;
}
/** Build's record of the signed plan. */
export interface AdaptBuild { readonly planDigest: string; readonly signature: unknown; readonly compiledAt: string; readonly previousPlanDigest: string | null;
  readonly diff: PlanDiff | null;
  /** Slice B: the memory policy Build wrote (workspace-relative path, file sha256, the policy). */
  readonly memoryPolicy?: { readonly path: string; readonly sha256: string; readonly policy: Record<string, unknown> };
  /** Slice B: the context plugin Build wrote (file sha256; `sha256` is the frame text's, the one a probe looks for). */
  readonly context?: { readonly path: string; readonly fileSha256: string; readonly sha256: string; readonly name: string; readonly order: number; readonly source: string };
  /** Slice B: the Enforce manifest Build wrote after them, or the refusal's code. */
  readonly manifest?: { readonly manifestId: string; readonly path: string } | { readonly error: string } }
export const buildOf = (spec: Record<string, unknown>): AdaptBuild | null => {
  const build = (spec.build ?? null) as AdaptBuild | null;
  return build !== null && build.planDigest === proposedPlan(spec)?.digest ? build : null;
};

type Fields = Partial<Omit<A4ReadinessItem, "id" | "status">>;
const { item, waiting } = readinessItemBuilders("recommendation");

const activePlanLockItem = (): A4ReadinessItem => waiting("active_plan_lock", ["ACTIVE_PLAN_LOCK_MISMATCH"], {
  kind: "source_unavailable", section: "governance", mandatory: false,
  nextAction: { label: "The workspace's active plan was compiled against an older catalog and fails its lock check, so sessions under it are refused: "
    + `recompile and re-approve (Build this plan again on the shipped catalog, then activate it with ${ACTIVATE_PLAN_EFFECT_ID} at completion)` }
});

/** Whether the project has reached `step` at Adapt (any later stage counts; an earlier one has not). */
export function reached(state: A4ReadinessState, step: A4Step): boolean {
  if (state.project.stage !== "adapt") return state.project.stage === "activate";
  return A4_STEPS.indexOf(state.project.step) >= A4_STEPS.indexOf(step);
}

/** The consumption of an Adapt (or `stage`'s) completion gate on `revisionNo`, or undefined while none is consumed. */
export function adaptCompletionConsumed(state: A4ReadinessState, revisionNo: number, stage: "adapt" | "activate" = "adapt"): A4ReadinessState["chain"][number] | undefined {
  const gateIds = new Set(state.gates.filter((row) => row.stage === stage && row.gate === "completion" && row.revision_no === revisionNo).map((row) => row.gate_id));
  return state.chain.find((link) => link.kind === "GATE_CONSUMED" && typeof link.body.gateId === "string" && gateIds.has(link.body.gateId));
}

/**
 * The owner acknowledgement of `itemId` on `revisionNo` (the head by default). Once an Adapt (or `stage`'s) completion gate on that
 * revision is consumed, the one in force at the consumption (recorded before it, unexpired then) stays the record, after
 * it expires and after the head moves on (the conformance statement P1-62 binds). Before that, the newest one unexpired at
 * `now`, whether or not the evaluator counts it (acknowledgeable): conformanceView reads the evaluated item's
 * `acknowledged` there instead, and lists none on a revision the head moved past without a consumption. Null when none.
 */
export function acknowledgementOf(state: A4ReadinessState, itemId: string, now: number, revisionNo = state.project.revision_no, stage: "adapt" | "activate" = "adapt"):
  { by: string; ts: number; reason: string; expiresTs: number } | null {
  const consumed = adaptCompletionConsumed(state, revisionNo, stage);
  const asOf = consumed === undefined ? now : typeof consumed.body.ts === "number" ? consumed.body.ts : Number.POSITIVE_INFINITY;
  const link = [...state.chain].reverse().find((candidate) => candidate.kind === "ACKNOWLEDGED" && candidate.body.itemId === itemId
    && candidate.revisionNo === revisionNo && (consumed === undefined || candidate.seq < consumed.seq));
  const { actorKey, ts, reason, expiresTs } = link?.body ?? {};
  return typeof actorKey === "string" && typeof ts === "number" && typeof reason === "string" && typeof expiresTs === "number" && expiresTs > asOf
    ? { by: actorKey, ts, reason, expiresTs } : null;
}

/**
 * The owner-settled requirements (design §10.3 Exceptions): each mandatory requirement the plan leaves unresolved, under
 * `ack`, the owner's acknowledgement of `plan_unresolved`. They stay `unresolved` in the plan and in every count; P2-24
 * owns a true exception.
 */
export function ownerOutOfScope(plan: CompiledPlan | null, ack: { by: string; ts: number; reason: string } | null):
  Array<{ controlId: string; by: string; ts: number; reason: string }> {
  if (ack === null || plan === null) return [];
  return plan.requirements.filter((row) => row.mandatory && row.applicability === "unresolved").map((row) => ({ controlId: row.controlId, by: ack.by, ts: ack.ts, reason: ack.reason }));
}

/** One lifecycle-bridge row (design §7 item 9): the control, whether A4 evidence satisfies it, the ref and why. */
interface BridgeRow { readonly target: "staging"; readonly controlId: string; readonly status: "satisfied" | "not_evaluated";
  readonly evidenceRef: string | null; readonly claimKind: string | null; readonly reason: string; readonly satisfiedBy: string }

/**
 * Adapt's rows of the lifecycle bridge (testing → staging), the only source of `controlsSatisfied` for that advance; P1-62's
 * wrapper reads them and the release record keeps each row's ref, claim kind and reason. `integration_tests_passing`
 * needs every Assemble build session on a non-stub provider with each pinned check passed and none failed, and the
 * executed_test ref Review recorded; `security_review_signed` a `review_record` entry of the Adapt completion rule met by
 * an admitted external record (a role vote is an acknowledgement, never a review); `deployment_plan_approved` the
 * consumed Activate direction gate.
 */
export function stagingBridge(state: A4ReadinessState): BridgeRow[] {
  const row = (controlId: string, evidenceRef: string | null, claimKind: string | null, reason: string): BridgeRow => ({ target: "staging", controlId,
    status: evidenceRef === null ? "not_evaluated" : "satisfied", evidenceRef, claimKind, reason,
    satisfiedBy: LIFECYCLE_BRIDGE.find((entry) => entry.controlId === controlId)?.satisfiedBy ?? "" });
  const assemble = state.revisions.filter((revision) => revision.stage === "assemble").at(-1);
  const sessions = assemble === undefined ? [] : ((JSON.parse(assemble.spec_json) as { review?: { sessions?: unknown } }).review?.sessions ?? []) as
    Array<{ stub?: unknown; validation?: { allPassed?: unknown; failed?: unknown } }>;
  const executed = Array.isArray(sessions) ? sessions : [];
  const passing = executed.length > 0 && executed.every((session) => session.stub === false && session.validation?.allPassed === true && session.validation.failed === 0);
  const test = passing ? state.refs.find((ref) => ref.revisionNo === assemble!.revision_no && ref.method === "executed_test" && ref.status === "resolved") : undefined;
  const rule = gatePolicyOf(state.chain).gates["adapt.completion"];
  const completion = latestGate(state, "adapt", "completion");
  const record = rule.requiredReviews.some((entry) => entry.kind === "review_record") && completion !== null
    ? state.refs.find((ref) => ref.revisionNo === completion.revision_no && ref.lane === "verified") : undefined;
  const direction = latestGate(state, "activate", "direction");
  const released = direction !== null && state.chain.some((link) => link.kind === "GATE_CONSUMED" && link.body.gateId === direction.gate_id);
  return [
    row("integration_tests_passing", test === undefined ? null : `${test.refKind}:${test.refId}`, test?.claimKind ?? null,
      test !== undefined ? "executed checks passed on a non-stub provider" : executed.some((session) => session.stub !== false) ? "stub provider"
        : executed.length === 0 ? "no executed test" : passing ? "no executed_test ref resolves" : "checks failed or pending"),
    row("security_review_signed", record === undefined ? null : `${record.refKind}:${record.refId}`, record?.claimKind ?? null,
      record !== undefined ? "admitted external review record" : "REVIEW_NOT_INDEPENDENT: no review_record entry is met by an admitted external record"),
    row("deployment_plan_approved", released ? `gate:${direction!.gate_id}` : null, released ? "self_reported" : null,
      released ? "Activate direction gate consumed" : "the Activate direction gate (release approval) is not consumed")
  ];
}

/** The plan items (design §10.3 Readiness): compile, facts, conflicts, the owner-settled unresolved set and the catalog lock. */
function planItems(state: A4ReadinessState, query: A4ReadinessQuery, spec: Record<string, unknown>, answers: readonly A4Answer[], regulated: boolean): A4ReadinessItem[] {
  const plan = currentPlan(spec, answers);
  if (plan === null) {
    const error = understandingCurrent(spec, answers) ? understandingOf(spec)?.facts.compileError ?? null : null;
    return [error === null ? waiting("plan_compiled", ["PRODUCED_AT_UNDERSTAND"], { nextAction: { label: "Run Understand to compile the plan" } })
      : item("plan_compiled", "BLOCKED", { kind: "evidence_missing", reasonCodes: ["PLAN_MISSING", `COMPILE_ERROR:${error.code}`],
        nextAction: { label: `The plan did not compile (${error.message.slice(0, 300)}); change the answers and run Understand again` } })];
  }
  const unresolved = plan.requirements.filter((row) => row.applicability === "unresolved");
  const missingFacts = [...new Set(plan.requirements.flatMap((row) => row.missingFacts))].sort();
  const mandatory = unresolved.filter((row) => row.mandatory);
  const conflicts = plan.conflicts.filter((conflict) => conflict.resolution === "unresolved");
  const settled = ownerOutOfScope(plan, acknowledgementOf(state, "plan_unresolved", query.now));
  const revision = state.revisions.find((row) => row.revision_no === state.project.revision_no);
  const boundLock = revision === undefined ? null : flatSlots(JSON.parse(revision.resource_digests_json))["plan.lockDigest"] ?? null;
  const lockMoved = query.live.driftedSlots?.includes("plan.lockDigest") === true || (boundLock !== null && boundLock !== lockDigestOf(plan.lock));
  return [
    item("plan_compiled", "READY", { reasonCodes: [`PLAN_STATUS:${plan.status}`, `PLAN:${plan.digest.replace(/^sha256:/, "").slice(0, 16)}`,
      `REQUIREMENTS:${plan.requirements.length}`] }),
    missingFacts.length === 0 ? item("plan_no_missing_facts", "READY", { mandatory: false })
      : waiting("plan_no_missing_facts", ["PLAN_MISSING_FACTS", ...missingFacts.map((fact) => `ANSWER_NEEDED:${fact}`)], { mandatory: false,
        nextAction: { label: `Answer ${missingFacts.join(", ")} (or leave them unknown: the requirements they decide stay unresolved)` } }),
    conflicts.length === 0 ? item("plan_conflicts_resolved", "READY")
      : item("plan_conflicts_resolved", "BLOCKED", { kind: "evidence_contradictory", reasonCodes: ["PLAN_BLOCKED", ...conflicts.slice(0, 16).map((conflict) => `CONFLICT:${conflict.parameter}`)] }),
    mandatory.length === 0 ? item("plan_unresolved", "READY", { reasonCodes: unresolved.map((row) => `UNRESOLVED_OPTIONAL:${row.controlId}`) })
      // Never READY while one stays unresolved: an owner's out_of_scope is an acknowledgement (OWNER_ACKNOWLEDGED), not a decision,
      // and a regulated project takes none (a4Readiness.acknowledgeable): it activates only a ready plan.
      : waiting("plan_unresolved", ["PLAN_MISSING_FACTS", ...mandatory.slice(0, 32).map((row) => `UNRESOLVED:${row.controlId}`),
        ...(regulated ? ["REGULATED_READY_PLAN_ONLY"] : settled.length > 0 ? ["OWNER_OUT_OF_SCOPE", "KEY:P2-24"] : [])], { kind: "review_pending",
        nextAction: { label: regulated ? "A regulated project activates only a ready plan: answer the missing facts"
          : "Answer the missing facts under Ask, or a project owner marks the unresolved requirements out of scope with a reason (Acknowledge); they stay unresolved in the record" } }),
    lockMoved ? item("plan_lock_drift", "BLOCKED", { kind: "scope_changed", reasonCodes: ["PLAN_LOCK_DRIFT", "RESOURCE_DRIFTED"],
      nextAction: { label: "catalog lock changed: the plan was compiled against another catalog; run Understand again (reopen Adapt once past it)" } })
      : item("plan_lock_drift", "READY")
  ];
}

/** This project's DeploymentProfile id (adaptPolicy.profileFromAnswers): one profile per project. */
export const profileIdOf = (projectId: string): string => `a4-${projectId}`;

/**
 * The signing and activation items. Build signs the proposed plan; Review records the conformance statement. A regulated
 * project activates the plan at completion through the effect a4.adapt.activate_plan, so `plan_activated` waits, from
 * Review on (it never holds the direction gate), until an owner opens it on this cycle's completion gate before
 * completing (complete then runs it; consumeGate refuses a plain consumption while it is open). A non-regulated project
 * completes with the plan signed and not activated (PLAN_SIGNED_NOT_ACTIVATED, once Build signed it); an owner may still
 * open the effect before completing. A regulated project's activation is deferred only when activateControlPlan is
 * certain to refuse it as a weakening of another profile's active plan (the workspace has one active plan for every
 * agent), as read at the journal head the head revision binds, unmoved since (until this cycle's completion gate is
 * consumed): `plan_activated` then waits with PLAN_ACTIVATION_DEFERRED, mandatory from Review on, until an owner
 * acknowledges it with a reason (the only state of it an owner acknowledges, and only from Review on; recorded on the
 * conformance statement). Another profile's plan this one does not weaken, weakenings not known, or a read at another
 * head leave activation due. Whenever activation is
 * due, deferred or opened, a plan activateControlPlan is certain to refuse reads BLOCKED from Review on, before any gate
 * is consumed (before Review, a WAITING item that is not mandatory, so it never holds the direction gate): a blocked
 * plan (the ready-plan floor holds for every regulated project), or, when due or opened, one weaker than the
 * workspace's active plan (Review's check of this build, else Understand's). An open made after the gate was consumed
 * counts only once an attempt follows it (rerunExecutorEffect).
 */
function signingItems(state: A4ReadinessState, query: A4ReadinessQuery, spec: Record<string, unknown>, answers: readonly A4Answer[], revisionNo: number | null,
  regulated: boolean): A4ReadinessItem[] {
  const proposed = proposedFor(spec, answers);
  const build = proposed ? buildOf(spec) : null;
  const review = (proposed && build !== null ? spec.review ?? null : null) as { conformance?: { status?: unknown; reason?: unknown;
    counts?: Record<string, unknown> }; head?: { weakensActive?: unknown; activePlan?: unknown } } | null;
  const completionGateId = [...state.chain].reverse().find((link) => link.kind === "GATE_REQUESTED" && link.body.stage === "adapt"
    && link.body.gate === "completion" && link.revisionNo === revisionNo)?.body.gateId;
  const consumed = completionGateId === undefined ? undefined
    : state.chain.find((link) => link.kind === "GATE_CONSUMED" && link.body.gateId === completionGateId);
  const startedAfter = (seq: number): boolean => state.chain.some((link) => link.kind === "EFFECT_STARTED" && link.body.effect === ACTIVATE_PLAN_EFFECT_ID
    && link.body.gateId === completionGateId && link.seq > seq);
  const opened = completionGateId === undefined ? undefined : [...state.chain].reverse().find((link) => link.kind === "EFFECT_GATE_OPENED"
    && link.body.effect === ACTIVATE_PLAN_EFFECT_ID && link.body.gateId === completionGateId
    && (consumed === undefined || link.seq < consumed.seq || startedAfter(link.seq)));
  // Only this cycle's activation counts: a TUNE or REOPEN leaves an earlier cycle's EFFECT_FINISHED on the chain.
  const attempts = new Set(state.chain.filter((link) => link.kind === "EFFECT_STARTED" && link.body.effect === ACTIVATE_PLAN_EFFECT_ID
    && completionGateId !== undefined && link.body.gateId === completionGateId).map((link) => link.body.effectId));
  const finished = state.chain.some((link) => link.kind === "EFFECT_FINISHED" && attempts.has(link.body.effectId));
  // A new request can receive votes after a failed activation, before the retry starts.
  // Only the original opening or one used by a new attempt can count towards activation itself.
  const failed = !finished && [...state.chain].reverse().find(row => row.kind === "EFFECT_FAILED" && attempts.has(row.body.effectId));
  const displayed = (failed && [...state.chain].reverse().find(row => row.kind === "EFFECT_GATE_OPENED"
    && row.body.gateId === completionGateId && row.body.effect === ACTIVATE_PLAN_EFFECT_ID && row.seq > failed.seq)) || opened;
  const conformance = review?.conformance ?? null;
  const counts = conformance?.counts ?? {};
  const plan = currentPlan(spec, answers);
  // The workspace has one active plan for every agent: activating this one replaces it, and activateControlPlan refuses
  // a plan weaker than it (Adapt never passes allowWeakening), so another profile's active plan is named up front.
  // Review's read of this build, else Understand's; an unknown profile (unreadable, not recorded) counts as this project's.
  const facts = understandingOf(spec)?.facts;
  const active = (review?.head !== undefined ? review.head.activePlan : facts?.activePlan) as { planDigest?: unknown; profileId?: unknown; entrySha256?: unknown }
    | null | undefined;
  const otherProfile = typeof active?.profileId === "string" && active.profileId !== profileIdOf(state.project.project_id);
  const replaces = [...(typeof active?.planDigest === "string" && active.planDigest !== plan?.digest ? ["REPLACES_ACTIVE_PLAN"] : []),
    ...(otherProfile ? ["ACTIVE_PLAN_OF_ANOTHER_PROFILE"] : [])];
  const weakens = review?.head?.weakensActive ?? (plan === null ? undefined : facts?.activationWeakenings);
  const refusal = Array.isArray(weakens) ? (weakens.length === 0 ? null : ["PLAN_WEAKENS_ACTIVE_PLAN", `WEAKENINGS:${weakens.length}`])
    : weakens === undefined || weakens === null ? null : ["ACTIVE_PLAN_UNREADABLE"];
  // Deferred only for a certain refusal: another profile's plan this one weakens, read at the journal head the head
  // revision binds (the record is read before the transaction that binds the slot) and unmoved since; drift not read is
  // not certain. With none recorded, another head, or an unreadable journal, activation stays due (and BLOCKED when it
  // is certain to fail for another reason). Once this cycle's completion gate is consumed the head check no longer
  // applies: complete read this item under it, and a head that moves later (any activation in the workspace) does not
  // turn a settled stage BLOCKED.
  const headRevision = state.revisions.find((row) => row.revision_no === state.project.revision_no);
  const boundHead = headRevision === undefined ? null : flatSlots(JSON.parse(headRevision.resource_digests_json))["plan.journalEntrySha256"] ?? null;
  const drifted = query.live.driftedSlots;
  const atBoundHead = typeof active?.entrySha256 === "string" && active.entrySha256 === boundHead && drifted !== null
    && !drifted.includes("plan.journalEntrySha256");
  const deferred = regulated && otherProfile && refusal?.[0] === "PLAN_WEAKENS_ACTIVE_PLAN" && (atBoundHead || consumed !== undefined);
  const due = (regulated && !deferred) || opened !== undefined;
  const blocker: Fields | null = finished ? null
    : (regulated || opened !== undefined) && plan !== null && plan.status !== "ready" ? { kind: "evidence_missing", reasonCodes: ["PLAN_BLOCKED", `PLAN_STATUS:${plan.status}`],
      nextAction: { label: "Only a ready plan activates (activateControlPlan refuses any other): resolve every mandatory requirement" } }
      : !due || refusal === null ? null : { kind: refusal[0] === "ACTIVE_PLAN_UNREADABLE" ? "source_unavailable" : "scope_changed", reasonCodes: [...refusal, ...replaces],
        nextAction: { label: refusal[0] === "ACTIVE_PLAN_UNREADABLE"
          ? "The workspace's active compiled plan does not verify, so activation would be refused: restore it, then run Understand or Review again"
          : "Activation would weaken the workspace's active plan, and activateControlPlan refuses that. A workspace has one active plan for every agent, so "
            + "a plan compiled for this agent cannot replace another agent's active plan until per-agent plans exist" } };
  const signedNotActivated = "Plan signed, not activated (the default for a non-regulated project). Activation is an explicit owner effect: open "
    + `${ACTIVATE_PLAN_EFFECT_ID} on the completion gate before completing${otherProfile ? " (it replaces another profile's plan: a workspace has one active plan for every agent)" : ""}; `
    + "once it finishes this project is regulated, and so is every project whose next revision records the active plan";
  const items = [
    build !== null ? item("plan_signed", "READY", { section: "implementation", reasonCodes: ["CONTROL_PLAN_SIGNED", "WORKSPACE_KEYS_ONLY"] })
      : waiting("plan_signed", ["PRODUCED_AT_BUILD"], { section: "implementation", mandatory: reached(state, "direction_approved") }),
    conformance === null ? waiting("conformance_statement", ["PRODUCED_AT_REVIEW"], { mandatory: reached(state, "built") })
      : item("conformance_statement", "READY", { reasonCodes: ["pass", "fail", "not_evaluated", "not_applicable", "unresolved"]
        .map((key) => `${key.toUpperCase()}:${Number(counts[key]) || 0}`) }),
    // Opened: the engine request's own status as Studio read it (APPROVAL_STATUS, as Assemble's effect_gate), REVIEW_STATUS_NOT_READ when unread.
    displayed && !finished && (query.live.driftedSlots?.length ?? 1) !== 0
      ? item("plan_review_opened", "BLOCKED", { kind: "scope_changed", section: "governance", mandatory: false,
        reasonCodes: ["RESOURCE_DRIFTED"], nextAction: { label: "Check the changed settings and request a new review in Adapt." } })
      : displayed !== undefined && typeof displayed.body.requestDigestSha256 === "string"
      ? item("plan_review_opened", "READY", { section: "governance", mandatory: false, reasonCodes: ["EFFECT_GATE_OPENED",
        query.live.engineRequests?.[String(displayed.body.approvalRequestId)] ? `APPROVAL_STATUS:${query.live.engineRequests[String(displayed.body.approvalRequestId)]}` : "REVIEW_STATUS_NOT_READ",
        `APPROVAL_REQUEST:${String(displayed.body.approvalRequestId)}:${displayed.body.requestDigestSha256}`, `GATE:${String(displayed.body.gateId)}`] })
      : item("plan_review_opened", "WAITING", { kind: "review_pending", section: "governance", mandatory: false, reasonCodes: ["EFFECT_GATE_NOT_OPEN"],
        nextAction: { label: `Once the completion gate has its quorum, an owner opens ${ACTIVATE_PLAN_EFFECT_ID}: a second, separately decided plan review` } }),
    finished ? item("plan_activated", "READY", { reasonCodes: ["PLAN_ACTIVATED"] })
      : blocker !== null ? item("plan_activated", reached(state, "reviewed") ? "BLOCKED" : "WAITING", { ...blocker, mandatory: reached(state, "reviewed") })
      : opened !== undefined ? (consumed === undefined ? item("plan_activated", "READY", { reasonCodes: ["ACTIVATED_AT_COMPLETION", ...replaces] })
        : waiting("plan_activated", ["PLAN_ACTIVATION_NOT_FINISHED", ...replaces], { kind: "review_pending", mandatory: false,
          nextAction: { label: `The activation complete started has not finished (effects.failed says why): after a failure an owner re-opens ${ACTIVATE_PLAN_EFFECT_ID}, then complete runs it again` } }))
        : due ? waiting("plan_activated", ["PLAN_NOT_ACTIVATED", ...replaces], { kind: "review_pending", mandatory: reached(state, "reviewed"),
          nextAction: { label: `A regulated project activates its plan at completion: once the completion gate has its quorum, an owner opens ${ACTIVATE_PLAN_EFFECT_ID}` } })
          // Never READY: a regulated project completes unactivated only on an owner's acknowledgement (OWNER_ACKNOWLEDGED), on the record.
          : deferred ? waiting("plan_activated", [PLAN_ACTIVATION_DEFERRED, ...replaces, ...refusal!], { kind: "review_pending", mandatory: reached(state, "reviewed"),
            nextAction: { label: "Another profile's plan is active, and this one would weaken it, so activateControlPlan refuses it (a workspace has one active plan for "
              + "every agent until per-agent plans exist). A regulated project completes with its plan signed, not activated, only once an owner acknowledges this "
              + (reached(state, "reviewed") ? "item with a reason (Acknowledge, before requesting the completion gate)"
                : "item with a reason after Review (each step before it records a new revision, and an acknowledgement counts only on its own), before requesting the completion gate")
              + "; the conformance statement records it" } })
            : build === null ? waiting("plan_activated", ["PRODUCED_AT_BUILD", ...replaces], { mandatory: false,
              nextAction: { label: "Build signs the plan; this project then completes with it signed, not activated, unless an owner opens the activation" } })
              : item("plan_activated", "READY", { reasonCodes: ["PLAN_SIGNED_NOT_ACTIVATED", ...replaces], nextAction: { label: signedNotActivated } })
  ];
  // A plan activated before a catalog change fails its lock check (loadActiveCompiledPolicy), which no restore fixes.
  if (query.live.storageHold?.reason === "ACTIVE_PLAN_LOCK_MISMATCH" || (active as { error?: unknown } | null | undefined)?.error === "ACTIVE_PLAN_LOCK_MISMATCH") {
    items.push(activePlanLockItem());
  }
  // AMC's own CONTROL_RESULT signature check, as Review recorded it and as the file reads now (live): integrity of bytes
  // under this workspace's keys, never a lane, never a claim. Only a notary-route signature or an unpinned issuer is a
  // local limit (not evaluated); any other failure, at Review or since (edited, deleted, re-signed), blocks.
  if (conformance !== null) {
    const code = (value: unknown): string[] => typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? [value] : [];
    const recorded = conformance.status === "verified" || conformance.status === "not_evaluated" ? conformance.status : "failed";
    const live = query.live.controlResults;
    const check = recorded === "failed" ? { status: "failed", reason: conformance.reason } : live === undefined || live === null
      ? { status: "unread", reason: "CONTROL_RESULTS_NOT_RECHECKED" } : recorded === "not_evaluated" && live.status === "verified" ? { status: recorded, reason: conformance.reason }
        : live;
    items.push(check.status === "verified" ? item("adapt.control_results_signature", "READY", { section: "integrity", reasonCodes: ["SELF_CHECK", "UNANCHORED"] })
      : check.status === "not_evaluated" ? item("adapt.control_results_signature", "NOT_EVALUATED", { section: "integrity", kind: "not_evaluated", mandatory: false,
        reasonCodes: ["CONTROL_RESULTS_NOT_VERIFIED_LOCALLY", ...code(check.reason)] })
        : check.status === "unread" ? item("adapt.control_results_signature", "NOT_EVALUATED", { section: "integrity", kind: "source_unavailable",
          reasonCodes: ["CONTROL_RESULTS_NOT_RECHECKED"], nextAction: { label: "The signed control results could not be checked again now; reload" } })
          : item("adapt.control_results_signature", "BLOCKED", { section: "integrity", kind: "evidence_untrusted",
            reasonCodes: ["CONTROL_RESULTS_INTEGRITY_FAILED", ...code(check.reason)],
            nextAction: { label: "The signed control results are missing, changed, unparsable or no longer verify: review again (Review writes a new signed set)" } }));
  }
  return items;
}

/**
 * The lockout (design §7 item 10, C-11): an active plan with L0-IDN-01 denies every native tool call without a verified
 * lease. Since P1-67 a Studio workspace-tools task started or resumed after activation runs under a lease Studio mints
 * with the workspace's lease key, so the item is READY through P1-67 and names who is still denied rather than hiding
 * them. Since P1-78 that lease names the task's signed-in principal, and L0-IDN-01 also requires a principal, so Studio
 * refuses at start (409 PRINCIPAL_UNRESOLVED) a task whose principal is not an active local users.yaml user, a
 * workspace-router session or the admin token included (PRINCIPAL_REQUIRED, NON_LOCAL_USER_SESSIONS_DENIED). Since P1-79
 * a CLI agent run, an SDK native client session, an ACP session and an in-process openAgentSession given no lease, with
 * workspace tools, mint their own lease while the plan requires a principal (RUN_LEASE), naming the active users.yaml
 * user whose username is the OS account, and their delegated children inherit it (DELEGATED_CHILDREN_INHERIT_LEASE); a
 * run whose OS account is not one is refused PRINCIPAL_UNRESOLVED before its session opens or a child starts. Tasks
 * started before activation carry none. Studio refuses to start any workspace-tools task when no lease can be minted
 * (LEASE_UNAVAILABLE). The item reads Studio's vault only: a locked one keeps the item WAITING (LEASE_NOT_ISSUED) and an
 * unread vault state is NOT_EVALUATED, never READY; a run's lease is signed in the run's own process, whose vault this
 * item does not see. The head revision's bound journal head decides only while it is current: a head moved since (an
 * activation from the CLI or another project), a journal that no longer verifies (every session refused) or an unread
 * slot is NOT_EVALUATED, never NO_ACTIVE_PLAN.
 */
function lockoutItem(state: A4ReadinessState, query: A4ReadinessQuery, regulated: boolean): A4ReadinessItem {
  const drifted = query.live.driftedSlots;
  if (drifted === null || drifted.includes("plan.journalEntrySha256")) {
    return item("adapt.plan.nativeSessionsAllowed", "NOT_EVALUATED", { section: "governance", mandatory: false,
      kind: drifted === null ? "source_unavailable" : "scope_changed", reasonCodes: [drifted === null ? "PLAN_JOURNAL_UNREAD" : "PLAN_HEAD_MOVED_OR_UNREADABLE", `NATIVE_TASK_LEASE:${NATIVE_LEASE_KEY}`],
      nextAction: { label: "The compiled-plan journal's head moved since this revision (an activation, this project's own included), or it does not verify "
        + "(then every session is refused): the next revision records the head again" } });
  }
  const revision = state.revisions.find((row) => row.revision_no === state.project.revision_no);
  const head = revision === undefined ? null : flatSlots(JSON.parse(revision.resource_digests_json))["plan.journalEntrySha256"] ?? null;
  const active = head !== null || state.chain.some((link) => link.kind === "EFFECT_FINISHED" && link.body.effect === ACTIVATE_PLAN_EFFECT_ID);
  if (!active && !regulated) return item("adapt.plan.nativeSessionsAllowed", "READY", { section: "governance", mandatory: false, reasonCodes: ["NO_ACTIVE_PLAN"] });
  const codes = [active ? "PLAN_ACTIVE" : "PLAN_ACTIVATED_AT_COMPLETION", "PLAN_DENIES_NATIVE_SESSION", `NATIVE_TASK_LEASE:${NATIVE_LEASE_KEY}`,
    `RUN_LEASE:${RUN_LEASE_KEY}`, "PRE_ACTIVATION_SESSIONS_DENIED", "DELEGATED_CHILDREN_INHERIT_LEASE", "PRINCIPAL_REQUIRED", "NON_LOCAL_USER_SESSIONS_DENIED"];
  const denied = "tasks started before it carry none and are denied every call; a task whose signed-in principal is not an active local users.yaml user "
    + "(a workspace-router session or the admin token included) is refused at start, 409 PRINCIPAL_UNRESOLVED, and so is a run whose OS account "
    + "is not one, PRINCIPAL_UNRESOLVED before its session opens or a delegated child starts";
  const vault = query.live.vaultUnlocked;
  if (active && vault !== true) {
    return item("adapt.plan.nativeSessionsAllowed", vault === null ? "NOT_EVALUATED" : "WAITING", { section: "governance", mandatory: false,
      kind: vault === null ? "source_unavailable" : "plan_denies_native_session", reasonCodes: [...codes, "LEASE_NOT_ISSUED", "VAULT_LOCKED"],
      nextAction: { label: "Studio mints a native task's lease with the workspace lease key, which Studio's vault holds: unlock it there, or every Studio "
        + "native start that needs one is refused. A CLI, SDK, ACP or in-process run signs its own lease with its own process's vault (AMC_VAULT_PASSPHRASE), "
        + `which this item does not read; ${denied}` } });
  }
  return item("adapt.plan.nativeSessionsAllowed", "READY", { section: "governance", mandatory: false, kind: "plan_denies_native_session", reasonCodes: codes,
    nextAction: { label: "Under an active plan, Studio native tasks with workspace tools started after activation run under a lease, and CLI agent "
      + "runs, SDK native client sessions, ACP sessions and in-process sessions with workspace tools mint their own, naming the active users.yaml user whose "
      + "username is the OS account, which their delegated children inherit; a run whose own process cannot unlock the vault fails to mint its "
      + `lease and is refused; ${denied}` } });
}

/**
 * The memory policy (slice B, src/a4/adaptMemoryPolicy.ts): Build writes it, Review re-reads it (the bytes Build wrote,
 * parsing as the policy). Enforcement is advisory: the item says so and never claims a limit is in force.
 */
function memoryItem(state: A4ReadinessState, spec: Record<string, unknown>, answers: readonly A4Answer[]): A4ReadinessItem {
  const build = proposedFor(spec, answers) ? buildOf(spec) : null;
  const written = build?.memoryPolicy;
  if (written === undefined) {
    return waiting("memory_policy_present", ["PRODUCED_AT_BUILD", "ENFORCEMENT:advisory"], { section: "implementation", mandatory: reached(state, "built"),
      nextAction: { label: reached(state, "built") ? "This Build wrote no memory policy: build again" : "Build writes the memory policy from your answers" } });
  }
  const checked = (spec.review as { memoryPolicy?: { parses?: unknown; sameBytes?: unknown; reason?: unknown } } | undefined)?.memoryPolicy ?? null;
  const policy = written.policy as { privacyClass?: unknown; retentionTag?: unknown };
  const facts = ["ENFORCEMENT:advisory", `PRIVACY:${String(policy.privacyClass)}`, `RETENTION:${String(policy.retentionTag)}`];
  // Fail closed: other bytes than Build wrote (MEMORY_POLICY_CHANGED), even ones that parse, are not Build's policy.
  if (checked !== null && (checked.parses !== true || checked.sameBytes !== true || checked.reason !== null)) {
    return item("memory_policy_present", "BLOCKED", { section: "implementation", kind: "evidence_contradictory",
      reasonCodes: [typeof checked.reason === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(checked.reason) ? checked.reason : "MEMORY_POLICY_INVALID", ...facts],
      nextAction: { label: "The memory policy on disk is not the one Build wrote: build again" } });
  }
  // The memory resource changed: without a new signed Enforce manifest the agent reads DRIFTED in Enforce.
  const manifest = build?.manifest;
  if (manifest === undefined || "error" in manifest) {
    return waiting("memory_policy_present", [`ENFORCE_MANIFEST_NOT_WRITTEN:${manifest === undefined ? "UNKNOWN" : manifest.error}`, ...facts], { section: "implementation",
      nextAction: { label: "Build wrote the memory policy but no signed Enforce manifest after it, so the agent reads DRIFTED in Enforce: build again" } });
  }
  return item("memory_policy_present", "READY", { section: "implementation", reasonCodes: [...facts, checked === null ? "REVIEW_RECHECK_PENDING" : "MEMORY_POLICY_PARSES"] });
}

/**
 * P2-26's regime retention floors as an Adapt blocker (P2-34): the memory policy's retention (`expiresAfterDays`, from the
 * answers Build writes) below the floor is BLOCKED; a floor that cannot be read is NOT_EVALUATED. The rules are
 * experimental until the D-08 experts review them, and the item says so.
 */
function retentionFloorItem(query: A4ReadinessQuery, answers: readonly A4Answer[]): A4ReadinessItem {
  const id = "memory_policy_retention_floor";
  const read = query.live.retentionFloor;
  if (read === undefined || read === null) {
    return item(id, "NOT_EVALUATED", { section: "governance", kind: "source_unavailable", reasonCodes: ["REGIME_FLOOR_UNREADABLE"],
      nextAction: { label: "The active compiled plan or the organisation floor could not be read, so the retention floors are unknown: repair or re-activate the plan, or see amc managed show" } });
  }
  const days = memoryPolicyFields(answerValues(answers)).fields.expiresAfterDays;
  if (read.floor === null) return item(id, "READY", { section: "governance", reasonCodes: ["NO_REGIME_FLOOR", `RETENTION_DAYS:${days}`] });
  const codes = [`RETENTION_DAYS:${days}`, `FLOOR_DAYS:${read.floor.days}`, ...read.floor.regimeIds.map((regimeId) => `REGIME:${regimeId}`),
    ...(regimeFloorWords(read.floor.regimeIds).includes("experimental") ? ["EXPERIMENTAL", "KEY:D-08"] : [])];
  if (days >= read.floor.days) return item(id, "READY", { section: "governance", reasonCodes: codes });
  return item(id, "BLOCKED", { section: "governance", kind: "evidence_contradictory", reasonCodes: ["MEMORY_RETENTION_BELOW_FLOOR", ...codes],
    nextAction: { label: `Answer memoryRetentionDays with at least ${read.floor.days} days: ${read.floor.regimeIds.join(", ")} keep logs that long (${regimeFloorWords(read.floor.regimeIds)})` } });
}

/** Informational items: clocks to classify, the completion rule's required reviews by kind, the sources' status, data handling. */
function contextItems(state: A4ReadinessState, query: A4ReadinessQuery, answers: readonly A4Answer[], understanding: AdaptUnderstanding | null): A4ReadinessItem[] {
  const clocks = understanding?.facts.clocks ?? [];
  const rule = gatePolicyOf(state.chain).gates["adapt.completion"];
  const gate = latestGate(state, "adapt", "completion");
  const status = gate === null ? null : gateStatus(state, gate, query.policy, query.now);
  const pending = new Set((status === null ? rule.requiredReviews : pendingReviews(state, status)).map((entry) => JSON.stringify(entry)));
  const configs = understanding?.facts.configs ?? null;
  const untrusted = configs === null ? [] : Object.entries(configs).filter(([, config]) => config.state === "invalid").map(([name]) => name);
  const values = answerValues(answers);
  return [
    configs === null ? waiting("configs_trusted", ["PRODUCED_AT_UNDERSTAND"], { section: "implementation" })
      : untrusted.length > 0 ? item("configs_trusted", "BLOCKED", { section: "implementation", kind: "evidence_untrusted", reasonCodes: ["CONFIG_UNTRUSTED", ...untrusted.map((name) => `CONFIG:${name}`)] })
        : item("configs_trusted", "READY", { section: "implementation", reasonCodes: Object.entries(configs).filter(([, config]) => config.state === "missing").map(([name]) => `MISSING:${name}`) }),
    clocks.length === 0 ? item("clocks_classified", "READY", { mandatory: false, reasonCodes: ["NO_CLOCK_CANDIDATES"] })
      : waiting("clocks_classified", ["NEEDS_CLASSIFICATION", ...clocks.slice(0, 32).map((clock) => `CLOCK:${clock.clockId}`)], { mandatory: false, kind: "review_pending",
        nextAction: { label: "Each reporting clock listed for these stations is a candidate an operator confirms; AMC decides none, and has no rules yet that suggest a class" } }),
    rule.requiredReviews.length === 0 ? item("required_entries_satisfied", "READY", { section: "governance", mandatory: false })
      : item("required_entries_satisfied", pending.size === 0 ? "READY" : "WAITING", { section: "governance", mandatory: false, kind: pending.size === 0 ? null : "review_pending",
        reasonCodes: rule.requiredReviews.map((entry) => `ENTRY:${entry.kind}${entry.role === undefined ? "" : `:${entry.role}`}:${pending.has(JSON.stringify(entry)) ? "pending" : "met"}`
          + (entry.kind === "role_vote" ? ":ACKNOWLEDGEMENT_NOT_REVIEW" : "")) }),
    waiting("regulatory_sources_status", ["EXPERT_REVIEW_PENDING", "KEY:D-08"], { kind: "review_pending", mandatory: false,
      nextAction: { label: CATALOG_EXPERIMENTAL_NOTICE } }),
    item("data_handling_declared", "READY", { mandatory: false, reasonCodes: [
      ...(factList(factAnswer(answers, "dataClasses")?.value) === null ? ["DATA_CLASSES_UNKNOWN"] : []),
      ...(["dataResidency", "dataRetention"].filter((id) => textValue(values.get(id)) === null).map((id) => `NOT_DECLARED:${id}`)),
      "ENFORCEMENT:none", "KEY:P2-01", "KEY:P2-02"] }),
    item("lifecycle_bridge", "NOT_EVALUATED", { kind: "not_evaluated", mandatory: false,
      reasonCodes: [...stagingBridge(state).map((row) => `BRIDGE:${row.controlId}:${row.status}`), `KEY:${LIFECYCLE_SEAM_KEY}`],
      nextAction: { label: "testing → staging advances only on the rows above with refs; A4 advances it after Activate's release, never Adapt" } })
  ];
}

/** Adapt's readiness items (design §10.3); `sod` and the two gates are the governance items every stage carries. */
export function adaptItems(state: A4ReadinessState, query: A4ReadinessQuery): A4ReadinessItem[] {
  const { spec, answers, revisionNo } = adaptSpecOf(state);
  const gaps = answerGaps(answers, carriedValues(state));
  const askCodes = askGapCodes(gaps);
  const proposed = proposedFor(spec, answers);
  const understanding = understandingOf(spec);
  const regulated = isRegulated(state, query.floor);
  const unknownFacts = (Object.keys(FACTS) as AdaptFact[]).filter((fact) => {
    const value = factAnswer(answers, fact)?.value;
    return FACTS[fact] === "list" ? factList(value, fact) === null : factTerm(value) === null;
  });
  return [
    askCodes.length === 0 ? item("ask_complete", "READY")
      : waiting("ask_complete", askCodes, { nextAction: { label: gaps.carried.length > 0
        ? "Run Understand to carry the Aspire answers again" : "Answer or confirm the listed questions" } }),
    !reached(state, "understood") ? waiting("understanding_confirmed", ["UNDERSTANDING_NOT_CONFIRMED"])
      : state.project.stage === "adapt" && !understandingCurrent(spec, answers)
        ? waiting("understanding_confirmed", ["UNDERSTANDING_STALE"], { nextAction: { label: "Answers changed: run Understand again, then confirm it" } })
        : item("understanding_confirmed", "READY"),
    unknownFacts.length === 0 ? item("profile_facts_complete", "READY", { mandatory: false })
      : waiting("profile_facts_complete", unknownFacts.map((fact) => `FACT_UNKNOWN:${fact}`), { mandatory: false,
        nextAction: { label: "Unknown facts stay unknown (null) and leave the requirements they decide unresolved" } }),
    proposed ? item("plan_proposed", "READY")
      : waiting("plan_proposed", [spec.schema === ADAPT_SPEC_SCHEMA ? "PLAN_STALE" : "NOT_PROPOSED"], { nextAction: proposeNextAction(state, "adapt", "Propose the plan") }),
    ...planItems(state, query, spec, answers, regulated),
    ...signingItems(state, query, spec, answers, revisionNo, regulated),
    lockoutItem(state, query, regulated),
    memoryItem(state, spec, answers),
    retentionFloorItem(query, answers),
    ...contextItems(state, query, answers, understanding)
  ];
}
