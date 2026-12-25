import { houseChanged } from "../org/houseEvents.js";
import { z } from "zod";
import YAML from "yaml";
import type { IncomingMessage, ServerResponse } from "node:http";
import { approvalPolicyPath, captureApprovalPolicyPublication, defaultApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { approvalPolicySchema, type ApprovalClassPolicy } from "../approvals/approvalPolicySchema.js";
import { ACTION_CLASSES, ACTION_CLASS_TITLES } from "../governor/actionCatalog.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { assertOwnerMode, getMode } from "../mode/mode.js";
import { writeStudioAuditEvent } from "../studio/studioAudit.js";
import { apiError, apiSuccess, bodyJsonSchema, isRequestBodyError } from "./apiHelpers.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const edit = z.strictObject({
  actionClass: z.enum(ACTION_CLASSES),
  requiredApprovals: z.number().int().min(0),
  ttlMinutes: z.number().int().positive().max(525600),
  /** Left out, it stays as the signed rule has it. */
  requireDistinctUsers: z.boolean().optional(),
  rolesAllowed: z.array(z.enum(["APPROVER", "AUDITOR", "OWNER"])).nonempty().max(3)
    .refine(roles => new Set(roles).size === roles.length),
  expectedDigest: digest,
  confirmDigest: digest.optional(),
  confirmWeaker: z.literal(true).optional()
});

function shown(rule: ApprovalClassPolicy) {
  return { requiredApprovals: rule.requiredApprovals, ttlMinutes: rule.ttlMinutes, rolesAllowed: rule.rolesAllowed,
    requireDistinctUsers: rule.requireDistinctUsers };
}

function warnings(start: ApprovalClassPolicy, before: ApprovalClassPolicy, after: ApprovalClassPolicy): string[] {
  const result: string[] = [];
  if (after.requiredApprovals < before.requiredApprovals)
    result.push("Only " + after.requiredApprovals + " people will have to say yes instead of " + before.requiredApprovals + ".");
  if (after.ttlMinutes > start.ttlMinutes || after.ttlMinutes > before.ttlMinutes)
    result.push("Requests will stay open for " + after.ttlMinutes + " minutes. AMC starts with " + start.ttlMinutes + " minutes.");
  for (const role of after.rolesAllowed) {
    if (!start.rolesAllowed.includes(role) || !before.rolesAllowed.includes(role))
      result.push("People with the " + role.toLowerCase() + " role may also answer.");
  }
  if (before.requireDistinctUsers && !after.requireDistinctUsers) result.push("One person may answer more than once.");
  return result;
}

/** Kinds that AMC starts with different people keep them, unless an owner signed the rule without them. */
export const peopleStayDifferent = (start: Pick<ApprovalClassPolicy, "requireDistinctUsers"> | undefined, rule: Pick<ApprovalClassPolicy, "requireDistinctUsers">): boolean =>
  start?.requireDistinctUsers === true && rule.requireDistinctUsers;

export async function editHouseApproval(req: IncomingMessage, res: ServerResponse, workspace: string,
  ownerId?: string, revalidate?: () => boolean): Promise<void> {
  if (!ownerId || !revalidate) return apiError(res, 403, "Sign in as an owner to change the rules.");
  if (getMode(workspace) === "agent") return apiError(res, 403, "AMC is running for agents. Open it in owner mode.", "AGENT_MODE");
  const changed = () => apiError(res, 409, "It changed while you were reading. Open it again.", "RULES_CHANGED");
  let started = false;
  try {
    if (new URL(req.url ?? "/", "http://studio").search)
      return apiError(res, 400, "Send the change in the form.", "INPUT_INVALID");
    const body = await bodyJsonSchema(req, edit);
    if (!revalidate()) return;
    const { actionClass, requiredApprovals, ttlMinutes, rolesAllowed, requireDistinctUsers, expectedDigest, confirmDigest, confirmWeaker } = body;
    const path = approvalPolicyPath(workspace), previous = captureOrgPairs([path]);
    const bytes = orgPairBytes(previous, path);
    if (!bytes || sha256Hex(bytes) !== expectedDigest) return changed();
    const checked = loadVerifiedApprovalPolicy(workspace, previous);
    const policy = checked.policy?.approvalPolicy;
    const before = policy?.actionClasses[actionClass];
    if (!before || !policy || checked.digest !== expectedDigest) return changed();
    const start = defaultApprovalPolicy().approvalPolicy.actionClasses[actionClass]!;
    // A stricter two-person rule cannot be stepped down through a series of individual edits.
    // A rule that an owner signed below AMC's start keeps its number when only something else changes.
    const minimum = before.requiredApprovals < start.requiredApprovals ? before.requiredApprovals
      : Math.max(start.requiredApprovals, Math.min(2, before.requiredApprovals));
    const floor = (message: string) => apiError(res, 409, message, "APPROVAL_FLOOR");
    if (requiredApprovals < minimum)
      return floor("Keep at least " + minimum + (minimum === 1 ? " approval." : " approvals from different people."));
    if (requireDistinctUsers === false && peopleStayDifferent(start, before))
      return floor("AMC keeps different people for this kind of action.");
    if (actionClass === "SECURITY" && !rolesAllowed.includes("AUDITOR"))
      return floor("Keep the auditor role. A project needs an auditor to check its rules.");
    if (policy.a4?.maxTtlMinutes !== undefined && ttlMinutes > policy.a4.maxTtlMinutes && ttlMinutes > before.ttlMinutes)
      return floor("The project rules allow at most " + policy.a4.maxTtlMinutes + " minutes.");
    const { ownYesFor: _names, ...plain } = before, changesNumber = requiredApprovals !== before.requiredApprovals; // the own yes for a command goes with the old number
    const after = { ...(changesNumber ? plain : before), requiredApprovals, ttlMinutes, rolesAllowed,
      // A program that asks for more yeses and says nothing about the people means more people.
      requireDistinctUsers: requireDistinctUsers ?? (before.requireDistinctUsers || requiredApprovals > Math.max(1, before.requiredApprovals)) };
    const weaker = warnings(start, before, after);
    const view = { actionClass, name: ACTION_CLASS_TITLES[actionClass], before: shown(before), after: shown(after), weaker };
    // Preserve extensions, comments and project floors. Reject aliases that also change another rule.
    const document = YAML.parseDocument(bytes.toString("utf8"));
    for (const [key, value] of Object.entries(shown(after))) document.setIn(["approvalPolicy", "actionClasses", actionClass, key], value);
    if (changesNumber) document.deleteIn(["approvalPolicy", "actionClasses", actionClass, "ownYesFor"]);
    const replacement = Buffer.from(document.toString());
    const expected = { approvalPolicy: { ...policy, actionClasses: { ...policy.actionClasses, [actionClass]: after } } };
    if (canonicalize(approvalPolicySchema.parse(YAML.parse(replacement.toString("utf8")) as unknown)) !== canonicalize(expected))
      return changed();
    const nextDigest = sha256Hex(replacement);
    const previewDigest = sha256Hex(canonicalize({ ownerId, expectedDigest, nextDigest, view }));
    const preview = { ...view, expectedDigest, nextDigest, previewDigest };
    if (!confirmDigest) return apiSuccess(res, { ...preview, applied: false });
    if (confirmDigest !== previewDigest) return changed();
    if (weaker.length && !confirmWeaker)
      return apiError(res, 409, weaker.join(" ") + " Confirm this change again.", "CONFIRM_WEAKER");
    const beforePublish = () => {
      if (res.headersSent || !revalidate()) throw new Error("Owner changed");
      assertOwnerMode(workspace, "policy approval edit");
    };
    const prepared = await captureApprovalPolicyPublication(workspace, replacement, { previous, beforePublish }).prepare();
    prepared.assertCurrent();
    started = true;
    prepared.publish();
    await prepared.appendSigned();
    prepared.assertCurrent();
    const { eventId } = writeStudioAuditEvent({ workspace, auditType: "CONSOLE_APPROVAL_RULE_UPDATED", severity: "HIGH",
      payload: { userId: ownerId, ...preview, confirmedWeaker: Boolean(confirmWeaker) } });
    houseChanged(workspace, "HOUSE_RULES_CHANGED");
    apiSuccess(res, { ...preview, applied: true, auditEventId: eventId });
  } catch (error) {
    if (res.headersSent) return;
    if (isRequestBodyError(error)) return apiError(res, error.statusCode, "Check the number, time and roles.", "INPUT_INVALID");
    if (started) return apiError(res, 409, "AMC could not finish recording the rules. Check the signed rules and history before trying again.", "SAVE_INCOMPLETE");
    changed();
  }
}
