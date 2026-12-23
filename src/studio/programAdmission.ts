import type { IncomingMessage } from "node:http";
import { preview, takeReview } from "../a4/reviewedChange.js";
import { listUsers } from "../auth/authApi.js";
import { acceptUnknownOption, budgetForAgent, budgetUsageSnapshot, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { resolveAgentId } from "../fleet/paths.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { managedForeignChildRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { getMode } from "../mode/mode.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { inspectRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { workspaceTrustVerdict } from "../security/workspaceTrust.js";
import { agentMarker } from "../vault/operatorContext.js";
import { aiWords } from "../llm/aiFailures.js";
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
  policy: (reserved?: boolean) => void;
}
export function personOnly(): never {
  throw new ProgramError(
    403,
    "PERSON_ONLY",
    "Sign in to AMC on this computer. With several accounts, only an owner can use a helper."
  );
}
export function blocked(why = "AMC cannot start a helper here. Check folder trust, hooks, spending limits and workspace rules."): never {
  throw new ProgramError(403, "POLICY_BLOCKED", why);
}
export function programPerson(req: IncomingMessage, workspace: string, native?: NativeTaskApiContext): Person {
  const carriers = ["authorization", "x-amc-admin-token", "x-amc-agent-token", "x-amc-lease", "x-api-key", "x-goog-api-key", "api-key"];
  if (!native?.currentAuth || !native.nativeCsrfToken || carriers.some(name => req.headers[name] !== undefined)) return personOnly();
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
  /** The first control that forbids a helper, in words that a person can act on. `reserved`: this turn is counted already. */
  const refusal = (reserved: boolean): string | null => {
    if (process.env.AMC_NO_SIGN === "1") return "AMC runs without signatures, so it cannot keep a record of a helper.";
    if (managedForeignChildRefusal(loadManagedState()) !== null) return "The rules of your organisation do not allow other programs here.";
    if (workspaceTrustVerdict(workspace).state !== "trusted")
      return "Look at this folder and trust it first. In a terminal, type amc trust workspace.";
    if (loadNativeCommandHooks(workspace).status !== "absent")
      return "This folder starts commands of its own (hooks). AMC does not start a helper beside them.";
    const firewall = inspectRuntimeFirewallPolicy(workspace);
    if (firewall.integrity === "invalid") return "The signature of the traffic filter does not fit. An owner has to look at it.";
    if (firewall.policy?.enabled && firewall.policy.mode === "block") return "The traffic filter of this workspace does not let a helper through.";
    if (killSwitchDenial(workspace, { kind: "model", agentId, providerId: "codex" })) return "Work is stopped here. An owner can open it again.";
    if (activeFreezeStatus(workspace, agentId).active) return "Work under the name " + agentId + " is stopped. An owner can open it again on the page Agents.";
    if (codexRouteIssue(workspace)) return "The rules of this workspace do not let your words go to Codex.";
    const budget = budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId);
    if (!budget) return "This workspace has no signed limit for chats. An owner can set one in House rules.";
    // Codex reports no price, so a limit in dollars cannot be kept.
    if (budget.daily.maxCostUsd !== null) return "The house rules set a limit in dollars. AMC cannot see what Codex costs, so it does not ask Codex.";
    if (reserved) return null;
    // Checked before the sign-in and version questions too. The signed reservation of a turn counts it, so it is never counted twice.
    const { daily, minute } = budgetUsageSnapshot(workspace, agentId, Date.now(), {
      trust: workspaceSelfTrust(workspace), ...acceptUnknownOption(budget),
    });
    if (budget.unknownTokenUsage !== "ALLOW_WITH_WARNING" && Math.max(daily.blockingUnknownLlmTokenRequests, minute.blockingUnknownLlmTokenRequests) > 0)
      return aiWords({ code: "SIZE_UNKNOWN" }, false);
    if (daily.llmRequests >= budget.daily.maxLlmRequests || daily.llmTokens >= budget.daily.maxLlmTokens) return aiWords({ code: "DAY_LIMIT" }, false);
    return minute.llmRequests >= budget.perMinute.maxLlmRequests || minute.llmTokens >= budget.perMinute.maxLlmTokens
      ? aiWords({ code: "MINUTE_LIMIT" }, false) : null;
  };
  const policy = (reserved = false) => {
    check();
    enabledHelper("codex");
    let why: string | null;
    try {
      why = refusal(reserved);
    } catch {
      return blocked(); // A control that AMC cannot read forbids it too.
    }
    if (why !== null) blocked(why);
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
