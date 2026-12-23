import { checkGateVote } from "./a4Gates.js";
import { livePrincipal } from "./a4Identity.js";
import { evaluateA4Readiness, gateStatus, isRegulated, reviewerAvailability, type A4ReadinessQuery, type A4ReadinessState } from "./a4Readiness.js";
import type { A4Principal, A4ReadinessV1 } from "./a4Schema.js";

/** The waiting list and project readiness share the same disclosure rule. */
export function deciderNames(viewer: A4Principal | null, asked: boolean | null, canVote: boolean,
  people: readonly A4Principal[]): string[] | null {
  return asked || canVote || viewer?.roles.some(role => role === "OWNER" || role === "AUDITOR")
    ? people.map(person => person.username).sort() : null;
}

type Next = NonNullable<A4ReadinessV1["nextGate"]>;

export function decidersOf(workspace: string, state: A4ReadinessState, query: A4ReadinessQuery, readiness: A4ReadinessV1,
  next: Next | null, potential: string[] | null): A4ReadinessV1["deciders"] {
  const { principal, stage, live } = query;
  if (state.project.stage !== stage) return null;
  const gate = next?.gate ?? (["direction", "completion"] as const).find(kind =>
    readiness.gates[kind]?.status === "PENDING" && readiness.gates[kind]?.revisionNo === state.project.revision_no);
  if (!gate) return null;
  const row = next ? undefined : state.gates.find(g => g.gate_id === readiness.gates[gate]?.gateId);
  const pending = row && gateStatus(state, row, query.policy, query.now);
  const unknown = { gate, gateId: row?.gate_id ?? null, count: null, people: null };
  if (!principal) return unknown;
  const keys = pending ? reviewerAvailability(state, live, {
    gate: pending, regulated: isRegulated(state, query.floor), rolesAllowed: pending.request.rolesAllowed, requiredReviews: [],
    excluded: new Set<string>(readiness.selfApprovalAllowed ? [] : JSON.parse(pending.row.excluded_keys_json) as string[])
  }).keys : potential;
  if (!keys) return unknown;
  const people: A4Principal[] = [];
  for (const key of keys) {
    const person = livePrincipal(workspace, "LOCAL_USER", key.slice("LOCAL_USER:".length), "browser_csrf", query.now);
    if ("ok" in person || person.roles.join() !== live.localRoles?.get(key)?.join()) return unknown;
    if (pending) {
      const asVoter = { ...query, principal: person };
      try {
        checkGateVote(state, pending, evaluateA4Readiness(state, asVoter), asVoter, person, {
          decision: "approve", reason: "Review", expectedGateSeq: pending.requestedSeq,
          expectedRequestDigestSha256: pending.row.binding_digest
        }, "a4d_preview", query.now);
      } catch { continue; }
    }
    people.push(person);
  }
  return { gate, gateId: row?.gate_id ?? null, count: people.length,
    people: deciderNames(principal, row?.requested_by_key === principal.key, people.some(p => p.key === principal.key), people) };
}

