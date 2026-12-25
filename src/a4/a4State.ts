/** Verified project reads for notices and audit papers, independent of stage execution. */
import { loadTrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { compactSpec, hydrateSpecJson } from "./a4Derived.js";
import { resolveRefs } from "./a4Evidence.js";
import { onePersonSince } from "./a4Identity.js";
import type { A4ReadinessState } from "./a4Readiness.js";
import {
  a4AnswerSchema, a4DecisionRowSchema, a4EvidenceRefRowSchema, a4GateRowSchema, a4RevisionRowSchema,
  practiceNow, type A4Answer, type A4ChainLink, type A4Stage
} from "./a4Schema.js";
import type { A4Store } from "./a4Store.js";

/**
 * The rows of one verified snapshot as readiness reads them; refs resolved against the ledger and the trust list now.
 * `integrity` reuses a ledger row's chain verdict within one governed attempt (resolveLedgerEvent).
 */
export function stateOf(store: A4Store, snapshot: ReturnType<A4Store["snapshot"]>, now: number, integrity?: Map<string, boolean>): A4ReadinessState {
  const refRows = snapshot.rows.a4_evidence_refs.map((row) => a4EvidenceRefRowSchema.parse(row));
  const resolved = resolveRefs(store.ledger, refRows, loadTrustContext(), now, undefined, integrity);
  return {
    project: snapshot.head, chain: snapshot.links, members: snapshot.members,
    // Readers see each Adapt plan the row binds by sha256 (a4Derived), checked; GET …/revisions/:n answers the stored form (storedSpecOf).
    revisions: snapshot.rows.a4_revisions.map((row) => a4RevisionRowSchema.parse(row))
      .map((row) => ({ ...row, spec_json: hydrateSpecJson(store.workspace, snapshot.head.project_id, row) })),
    gates: snapshot.rows.a4_gates.map((row) => a4GateRowSchema.parse(row)),
    decisions: snapshot.rows.a4_decisions.map((row) => a4DecisionRowSchema.parse(row)),
    refs: resolved.map((ref, index) => ({ ...ref, revisionNo: refRows[index]!.revision_no })), effects: snapshot.effects,
    practice: practiceNow(snapshot.links) && onePersonSince(store.workspace, createdTsOf(snapshot.links))
  };
}
/** The signed CREATED record's time; 0 when absent, so every user counts as added since (fail closed). */
const createdTsOf = (chain: readonly A4ChainLink[]): number => {
  const ts = chain.find((link) => link.kind === "CREATED")?.body.ts;
  return typeof ts === "number" ? ts : 0;
};
/** A revision's spec as its row stores it: state carries Adapt's plans hydrated, so a text that is not its digest's is compacted back (a4Derived). */
export function storedSpecOf(row: Pick<A4ReadinessState["revisions"][number], "stage" | "spec_json" | "spec_digest">): Record<string, unknown> {
  const spec = JSON.parse(row.spec_json) as Record<string, unknown>;
  return sha256Hex(row.spec_json) === row.spec_digest ? spec : compactSpec(row.stage, spec).spec;
}

/** The project's rows, read in one verified snapshot; refs resolved against the ledger and the trust list now. */
export const loadA4State = (store: A4Store, projectId: string, now: number): A4ReadinessState => stateOf(store, store.snapshot(projectId), now);

/** The newest revision recorded at `stage`: its spec, its answers (one that does not parse is left out) and its number. */
export function stageSpecOf(state: Pick<A4ReadinessState, "revisions">, stage: A4Stage): { spec: Record<string, unknown>; answers: A4Answer[]; revisionNo: number | null } {
  const revision = state.revisions.filter((row) => row.stage === stage).at(-1);
  const spec = revision ? JSON.parse(revision.spec_json) as Record<string, unknown> : {};
  const answers = Array.isArray(spec.answers) ? spec.answers.flatMap((answer) => {
    const parsed = a4AnswerSchema.safeParse(answer);
    return parsed.success ? [parsed.data] : [];
  }) : [];
  return { spec, answers, revisionNo: revision?.revision_no ?? null };
}
