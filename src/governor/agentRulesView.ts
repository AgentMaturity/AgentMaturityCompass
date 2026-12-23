/** What an owner sees before they change the rules of one agent: these rules, those of the workspace beside them, and what holds in the end. */
import { budgetForAgent, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { ActionClass } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { ownNumber } from "./agentDailyLimit.js";
import { AGENT_RULES_SAVED, agentRulesSchema, stopOf, type AgentRules, type AgentRulesState } from "./agentRules.js";
import { knownAgent } from "./agentRulesSave.js";
import { newestSignedRow } from "./newestSignedRow.js";
import { kindOutcomes, rulesInForce, type KindOutcome } from "./yesOutcomes.js";

interface Position extends Pick<KindOutcome, "outcome" | "sentence"> {
  /** How many a day. Null: no limit. */
  readonly aDay: number | null;
}
export interface AgentRulesView extends Pick<AgentRules, "agentId" | "actions" | "dailyLimits" | "folder"> {
  readonly state: AgentRulesState["state"];
  /** What the owner sends back as `expected`. */
  readonly digest: string | null;
  readonly savedBy: string | null;
  readonly sentence: string;
  readonly kinds: readonly { readonly actionClass: ActionClass; readonly house: Position; readonly agent: Position }[];
}

/** What an owner saved last, from its signed record. It is only shown, so that nobody saves an empty list in the place of a strict one. */
function lastSavedRules(workspace: string, agentId: string): AgentRules | null {
  try {
    const row = newestSignedRow(workspace, AGENT_RULES_SAVED, agentId), payload = row === null ? null : readEventPayload(workspace, row);
    return payload?.status !== "ok" || sha256Hex(payload.bytes) !== row?.payload_sha256 ? null
      : agentRulesSchema.parse((JSON.parse(payload.bytes.toString("utf8")) as { rules: unknown }).rules);
  } catch { return null; }
}

function houseNumbers(workspace: string, agentId: string): Partial<Record<ActionClass, number>> {
  try { return budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId)?.daily.maxToolExecutes ?? {}; }
  catch { return {}; } // nothing runs then, and each sentence says so
}

function sentenceOf(own: AgentRulesState, known: AgentRules | null): string {
  if (own.state === "refused") return `${stopOf(own)}${known === null ? " AMC has no readable record of what an owner saved." : ""}`;
  return known === null || (known.folder === null && Object.keys({ ...known.actions, ...known.dailyLimits }).length === 0)
    ? "This agent has no rules of its own. The rules of this workspace hold." : "This agent has stricter rules of its own.";
}

/** The answer of `/api/v1/policy/agent-rules`. While `state` is "refused", the rules in it are the ones an owner saved last. */
export function agentRulesView(workspace: string, agentName: string): AgentRulesView {
  const agentId = knownAgent(workspace, agentName), inForce = rulesInForce(workspace, agentId), { own } = inForce;
  const known = own.state === "signed" ? own.rules : own.state === "refused" ? lastSavedRules(workspace, agentId) : null;
  const most = houseNumbers(workspace, agentId), house = new Map(kindOutcomes({ ...inForce, own: { state: "none", digest: null } }).map((row) => [row.actionClass, row]));
  return { agentId, state: own.state, digest: own.digest, actions: known?.actions ?? {}, dailyLimits: known?.dailyLimits ?? {}, folder: known?.folder ?? null, savedBy: known?.savedBy ?? null,
    sentence: sentenceOf(own, known),
    kinds: kindOutcomes(inForce).map(({ actionClass, outcome, sentence }) => {
      const aDay = most[actionClass] ?? null, fewer = ownNumber(own, actionClass), all = house.get(actionClass)!;
      return { actionClass, house: { outcome: all.outcome, aDay, sentence: all.sentence },
        agent: { outcome, aDay: fewer === undefined ? aDay : Math.min(fewer, aDay ?? fewer), sentence } };
    }) };
}
