import { activeUserRecord } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import { needsPlanReview, type ApprovalDecisionKind, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { managedEsignRefusal, managedEsignSelectors } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { closedMeaningLabel } from "./esignRecord.js";
import { esignProblem, esignRequiredFor } from "./esignQuorum.js";
import { readEsignPolicy, type EsignPolicyState } from "./esignPolicy.js";
import { CLOSED_MEANINGS, esignRequirementSchema, type EsignAttachment, type EsignPolicy, type EsignRequirement,
  type EsignSelector } from "./esignSchemas.js";

/** Refusals of the esign rules carry this code; Studio maps it to HTTP 409. */
export class EsignRequiredError extends Error {
  readonly code = "ESIGN_REQUIRED";
  constructor(message: string) {
    super(`ESIGN_REQUIRED: ${message}`);
    this.name = "EsignRequiredError";
  }
}

const NATIVE_UPDATE_TOOL = "amc.governor.lifecycle-transition";
const SUBJECT_ERASURE_TOOL = "amc.vault.dsar.erase";

/** Selectors that name an approval request, most specific first. */
function approvalSelectorsFor(request: Pick<ApprovalRequestRecord, "toolName" | "actionClass">): EsignSelector[] {
  const specific: EsignSelector[] = request.toolName === NATIVE_UPDATE_TOOL ? ["approval:version"]
    : request.toolName === SUBJECT_ERASURE_TOOL ? ["approval:subject-erasure"] : [];
  return [...specific, `approval:class:${request.actionClass}`];
}

/** The meanings a rule allows, with labels fixed from the closed set or the signed policy. */
export function ruleMeanings(policy: EsignPolicy | null, ids: readonly string[] | undefined): Array<{ id: string; label: string }> {
  const chosen = ids ?? CLOSED_MEANINGS;
  return chosen.map(id => ({ id, label: closedMeaningLabel(id) ?? policy?.meanings?.find(meaning => meaning.id === id)?.label ?? id }));
}

type Rule = EsignPolicy["rules"][number];

/**
 * The rule that applies to a selector set: the workspace policy's first matching rule, or the organisation floor's
 * selector (any closed meaning, the request's own roles). The floor only adds; a workspace rule narrows meanings and
 * roles but cannot remove a floor selector.
 */
export function applicableEsignRule(selectors: readonly EsignSelector[], policy: EsignPolicyState, floorSelectors: readonly string[]):
  { selector: EsignSelector; rule: Rule | null; floor: boolean } | null {
  const rules = policy.state === "verified" ? policy.policy.rules : [];
  for (const selector of selectors) {
    const rule = rules.find(candidate => candidate.select === selector) ?? null;
    const floor = floorSelectors.includes(selector);
    if (rule !== null || floor) return { selector, rule, floor };
  }
  return null;
}

/**
 * Organisation floor selectors. A refused floor (a floor file that did not verify) throws: approval requests, approvals
 * and signing are refused until it is repaired. No floor at all yields none.
 */
export function floorEsignSelectors(): string[] {
  const state = loadManagedState();
  const refusal = managedEsignRefusal(state);
  if (refusal !== null) throw new EsignRequiredError(refusal);
  return managedEsignSelectors(state);
}

/**
 * The spread `prepareApprovalRequestRecord` adds: `{}` when no policy rule and no floor selector applies (the request's
 * bytes are exactly as before), else `{ esignRequirement }`. An invalid policy refuses the request (decision D5).
 */
export function esignRequirementFor(workspace: string, input: { toolName: string; actionClass: string; rolesAllowed: readonly UserRole[] }):
  { esignRequirement?: EsignRequirement } {
  const policy = readEsignPolicy(workspace);
  if (policy.state === "invalid") throw new EsignRequiredError(`no approval request was created: ${policy.missing}`);
  const applied = applicableEsignRule(approvalSelectorsFor(input as Pick<ApprovalRequestRecord, "toolName" | "actionClass">), policy, floorEsignSelectors());
  if (applied === null) return {};
  const allowed = input.rolesAllowed.filter(role => role !== "AGENT");
  const roles = applied.rule?.roles === undefined ? allowed : applied.rule.roles.filter(role => allowed.includes(role));
  if (roles.length === 0) throw new EsignRequiredError(`no approval request was created: the esign rule for ${applied.selector} names no role this request allows.`);
  const verified = policy.state === "verified" ? policy : null;
  return { esignRequirement: esignRequirementSchema.parse({
    selector: applied.selector,
    decisions: applied.rule?.decisions ?? ["APPROVE_EXECUTE"],
    meanings: ruleMeanings(verified?.policy ?? null, applied.rule?.meanings),
    roles,
    policy: verified === null || applied.rule === null ? null : { sequence: verified.sequence, policySha256: verified.policySha256 },
    floor: applied.floor
  }) };
}

const SIGN_COMMAND = "Sign it from your own terminal: amc approvals approve <id> --agent <agent> --mode <mode> --reason <text> --username <you> "
  + "--roles <roles> --session-token-file <file> --expect-request-digest <sha256> --sign <meaning>. Signing is never offered inside native chat.";

export function assertSigningAvailable(workspace: string): void {
  const policy = readEsignPolicy(workspace);
  if (policy.state === "invalid") throw new EsignRequiredError(`no decision was recorded: ${policy.missing}`);
  const floorRefusal = managedEsignRefusal(loadManagedState());
  if (floorRefusal !== null) throw new EsignRequiredError(`no decision was recorded: ${floorRefusal}`);
}

/** Preflight before any success audit. The engine repeats this check at the decision write. */
export function assertSignatureRequirement(workspace: string, request: ApprovalRequestRecord,
  decision: ApprovalDecisionKind, hasSignature: boolean): void {
  if (decision === "DENY") return;
  assertSigningAvailable(workspace);
  if (!hasSignature && esignRequiredFor(request, decision)) {
    const next = needsPlanReview(request) ? "Open the plan in Studio and choose Sign decision." : SIGN_COMMAND;
    throw new EsignRequiredError(`this request needs an electronic signature for ${decision}. No decision was recorded. ${next}`);
  }
}

/**
 * The decision-write check, one spread in `recordApprovalDecision`: returns `{}` or `{ esign }` and throws before anything
 * is written when an approval the request requires to be signed has no satisfying signature (terminal and Studio
 * approvals included). An unsigned DENY is always written. An invalid policy refuses approvals, never denials.
 */
export function esignDecisionFields(workspace: string, request: ApprovalRequestRecord, decision: {
  userId: string; username: string; roles: UserRole[]; decision: ApprovalDecisionKind; reason: string; expectedRequestDigestSha256?: string;
  authentication: "authenticated" | "self-asserted" | "terminal"; esign?: EsignAttachment;
}): { esign?: EsignAttachment } {
  assertSignatureRequirement(workspace, request, decision.decision, decision.esign !== undefined);
  if (decision.esign === undefined) return {};
  // The password was checked before a TSA call and a ledger write: a signer revoked, renamed or stripped of a role in
  // that gap leaves an orphan signature row and no decision.
  const signer = activeUserRecord(workspace, decision.userId);
  if (signer === null || signer.username !== decision.username || decision.roles.some(role => !signer.roles.includes(role))) {
    throw new EsignRequiredError("the signer is no longer an active user with these roles. No decision was recorded.");
  }
  const view = { approvalRequestId: request.approvalRequestId, agentId: request.agentId, userId: decision.userId, roles: decision.roles,
    decision: decision.decision, reason: decision.reason, requestDigestSha256: decision.expectedRequestDigestSha256, authentication: decision.authentication };
  const required = esignRequiredFor(request, decision.decision) ? request.esignRequirement! : null;
  const problem = esignProblem(required, request, view, decision.esign);
  if (problem !== null) throw new EsignRequiredError(`the electronic signature does not match this decision (${problem}). No decision was recorded.`);
  return { esign: decision.esign };
}
