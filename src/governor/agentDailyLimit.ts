/**
 * How many actions of a kind an agent has left today. Its own number, which an owner set lower than the number of the
 * workspace, counts everything the agent does, whichever way it takes: AMC's own agent, ToolHub, and another program that
 * AMC lets go ahead through its hooks. Each way looks before anybody is asked, and once more in the database transaction
 * that writes the row which counts, so two calls in the same moment never both take the last one.
 */
import { randomUUID } from "node:crypto";
import { dailyToolBudgetRefusal, evaluateBudgetStatus } from "../budgets/budgets.js";
import { AGENT_ACTION_COUNTED, projectBudgetUsage, readBudgetEvents, type BudgetUsage } from "../budgets/nativeBudgetUsage.js";
import { normalizeAgentId } from "../fleet/paths.js";
import type { Ledger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { ActionClass, EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { readAgentRules, stopOf, type AgentCallFacts, type AgentRulesState } from "./agentRules.js";

type Counted = Pick<AgentCallFacts, "workspace" | "agentId" | "actionClass">;

/** Capital letters and spaces do not make another agent of it. */
const sameAgent = (agentId: string) => (name: unknown): boolean => {
  try { return typeof name === "string" && normalizeAgentId(name) === normalizeAgentId(agentId); } catch { return false; }
};
const recorded = (workspace: string, ledger?: Ledger): readonly EvidenceEvent[] => readBudgetEvents(workspace, ledger, { trust: workspaceSelfTrust(workspace) });
/** The agent's own number for this kind, or undefined when only the number of the workspace holds. */
export const ownNumber = (own: AgentRulesState, actionClass: ActionClass): number | undefined =>
  own.state === "signed" ? (own.rules.dailyLimits as Partial<Record<ActionClass, number>>)[actionClass] : undefined;

/**
 * For each kind: why the agent has none left today by its own rules, or null. The verified records are read once, and only
 * when the agent has a number for a kind that somebody asks about. `rows` is for a caller that holds them already.
 */
export function agentNumbers(workspace: string, agentId: string, own: AgentRulesState = readAgentRules(workspace, agentId),
  rows: () => readonly EvidenceEvent[] = () => recorded(workspace)): (actionClass: ActionClass) => string | null {
  let today: BudgetUsage["daily"] | undefined;
  return (actionClass) => {
    const number = ownNumber(own, actionClass);
    if (number === undefined) return stopOf(own);
    today ??= projectBudgetUsage(rows(), agentId, Date.now(), { sameAgent: sameAgent(agentId) }).daily;
    return today.toolExecutes[actionClass] + today.toolPending[actionClass] < number ? null
      : `The rules of this agent allow ${number} of these a day (${actionClass}), and they are used up for today.`;
  };
}

/** Another call took the last one after AMC looked. `auditType` is the code ToolHub records for this refusal. */
export class UsedUpToday extends Error {
  override readonly name = "UsedUpToday";
  constructor(readonly auditType: "TOOLHUB_GOVERNED_CALL_DENIED" | "BUDGET_EXCEEDED", message: string) { super(message); }
}

/** Runs `write`, which adds ToolHub's row for this action, or throws `UsedUpToday`: by the agent's own number, or by the number of the workspace. */
export function countAction<T>(ledger: Ledger, { workspace, agentId, actionClass }: Counted, write: () => T): T {
  return runImmediateTransaction(ledger.db, () => {
    const own = agentNumbers(workspace, agentId, undefined, () => recorded(workspace, ledger))(actionClass);
    if (own !== null) throw new UsedUpToday("TOOLHUB_GOVERNED_CALL_DENIED", `budgets: ${own}`);
    const house = dailyToolBudgetRefusal(evaluateBudgetStatus(workspace, agentId, Date.now(), { ledger, trust: workspaceSelfTrust(workspace) }), actionClass);
    if (house !== null) throw new UsedUpToday("BUDGET_EXCEEDED", house);
    return write();
  });
}

/**
 * Takes one of each kind for a call that another program is about to run itself. Its hook decision does not count anywhere,
 * so a signed row of its own does. Returns why the call may not run, or null.
 */
export function countHookCall(ledger: Ledger, { workspace, agentId, actionId, kinds }: { readonly workspace: string; readonly agentId: string; readonly actionId: string; readonly kinds: readonly ActionClass[] }): string | null {
  const own = readAgentRules(workspace, agentId), counted = kinds.filter((kind) => ownNumber(own, kind) !== undefined);
  if (counted.length === 0) return stopOf(own);
  return runImmediateTransaction(ledger.db, () => {
    const usedUp = counted.map(agentNumbers(workspace, agentId, own, () => recorded(workspace, ledger))).find((reason) => reason !== null);
    if (usedUp !== undefined) return usedUp;
    const sessionId = `agent-count-${randomUUID()}`, meta = { auditType: AGENT_ACTION_COUNTED, trustTier: "OBSERVED", agentId, actionId, actionClasses: counted };
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-agent-count", binarySha256: sha256Hex("amc-agent-count-v1") });
    ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
    ledger.sealSession(sessionId);
    return null;
  });
}
