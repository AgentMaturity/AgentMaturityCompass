import type { IncomingMessage } from "node:http";
import { preview, takeReview } from "../a4/reviewedChange.js";
import { listUsers } from "../auth/authApi.js";
import { budgetForAgent, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { resolveAgentId } from "../fleet/paths.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { managedForeignChildRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { getMode } from "../mode/mode.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { inspectRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { workspaceTrustVerdict } from "../security/workspaceTrust.js";
import { agentMarker } from "../vault/operatorContext.js";
import { codexRouteIssue } from "../llm/providers/codexApp.js";
import {
  enabledHelper,
  helperWords,
  installation,
  limits,
  programChanged,
  ProgramError,
  type ProgramPin,
} from "../acp/client/helpers.js";
import type { NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import { isDirectPerson } from "./directPerson.js";
import { taskBodyHash } from "./nativeTaskDescriptors.js";

export interface Person {
  workspace: string;
  principalId: string;
  agentId: string;
  session: string;
  check: () => void;
  policy: () => void;
}
export function personOnly(): never {
  throw new ProgramError(
    403,
    "PERSON_ONLY",
    "Sign in to AMC on this computer. With several accounts, only an owner can use a helper."
  );
}
export function blocked(): never {
  throw new ProgramError(
    403,
    "POLICY_BLOCKED",
    "AMC cannot start a helper here. Check folder trust, hooks, spending limits and workspace rules."
  );
}
export function programPerson(req: IncomingMessage, workspace: string, native?: NativeTaskApiContext): Person {
  if (!native?.currentAuth || !native.nativeCsrfToken || req.headers["x-amc-lease"] !== undefined) return personOnly();
  const { principalId, nativeCsrfToken: session, currentAuth } = native;
  const agentId = resolveAgentId(workspace);
  // An HTTP keep-alive socket may close after the 202 while the live reader uses another one.
  // Check the original local connection once and refresh the session and signed role every time.
  let local = false;
  const check = () => {
    const auth = currentAuth();
    if (!auth) throw new ProgramError(401, "SESSION_REQUIRED", "Sign in to AMC again.");
    if (
      auth.sessionAuthSource !== "LOCAL_USER" ||
      auth.isAdmin ||
      auth.agentId ||
      auth.thisComputer ||
      auth.roles.has("AGENT") ||
      auth.userId === "local-demo" ||
      !auth.userId ||
      principalId !== "session:LOCAL_USER:" + auth.userId ||
      auth.nativeCsrfToken !== session ||
      agentMarker() !== null ||
      getMode(workspace) !== "owner" ||
      !native.executionAllowed() ||
      resolveAgentId(workspace) !== agentId
    )
      personOnly();
    const users = listUsers(workspace).filter((u) => u.status === "ACTIVE");
    const user = users.find((u) => u.userId === auth.userId);
    const role = user?.roles.includes("OWNER") ? "OWNER" : "OPERATOR";
    if (
      !user ||
      user.roles.includes("AGENT") ||
      !user.roles.includes(role) ||
      (users.length > 1 && role !== "OWNER") ||
      !auth.roles.has(role)
    )
      personOnly();
    if (!local) {
      if (!isDirectPerson(req, { authSource: auth.sessionAuthSource, roles: [...auth.roles] }, role)) personOnly();
      local = true;
    }
  };
  const policy = () => {
    check();
    enabledHelper("codex");
    try {
      const firewall = inspectRuntimeFirewallPolicy(workspace);
      if (
        managedForeignChildRefusal(loadManagedState()) !== null ||
        loadNativeCommandHooks(workspace).status !== "absent" ||
        workspaceTrustVerdict(workspace).state !== "trusted" ||
        firewall.integrity === "invalid" ||
        (firewall.policy?.enabled && firewall.policy.mode === "block") ||
        killSwitchDenial(workspace, { kind: "model", agentId, providerId: "codex" }) ||
        codexRouteIssue(workspace) ||
        !budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId)
      )
        blocked();
    } catch {
      blocked();
    }
  };
  check();
  return { workspace, principalId, agentId, session, check, policy };
}

export interface Decision {
  reviewId: string;
  digest: string;
}
function owner(p: Person) {
  return { workspace: p.workspace, actorId: p.principalId, session: p.session, kind: "program" as const, check: p.policy };
}
function binding(p: Person, pin: ProgramPin) {
  return { agentId: p.agentId, pin, program: enabledHelper("codex"), limits, words: helperWords };
}
export async function reviewProgram(p: Person, digest: string): Promise<object> {
  p.policy();
  const pin = installation();
  if (!pin || pin.executable.sha256 !== digest) return programChanged();
  const result = await preview(owner(p), async () => ({
    display: { files: [], warnings: [helperWords.scope, helperWords.payer, helperWords.warning, helperWords.history] },
    identities: binding(p, pin),
    publish: async () => pin,
  }));
  return { reviewId: result.reviewId, digest: result.digest, expiresTs: result.expiresTs };
}
export async function reviewedProgram(p: Person, decision: Decision): Promise<ProgramPin> {
  const { plan, check } = takeReview(owner(p), decision);
  const pin = installation();
  if (!pin || taskBodyHash(binding(p, pin)) !== taskBodyHash(plan.identities)) return programChanged();
  check();
  return (await plan.publish(check)) as ProgramPin;
}
