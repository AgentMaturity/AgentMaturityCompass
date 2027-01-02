/**
 * The stricter rules of one agent (governor/agentRules.ts) at the gateway, kept out of server.ts like the organisation floor
 * (gatewayManagedFloor.ts). A list that AMC cannot check stops everything. In the proxy AMC can neither ask a person nor
 * count, so every rule of the agent about the network closes it.
 */
import { refusalOf, readAgentRules, stopOf, type AgentRulesState } from "../governor/agentRules.js";
import { recordGatewayRefusal } from "./gatewayManagedFloor.js";

type Refused = Parameters<typeof recordGatewayRefusal>;
interface Request { readonly workspace: string; readonly agentId: string; readonly requestId: string; readonly logger: Refused[0];
  readonly append: (input: { eventType: "audit"; payload: string; meta: Record<string, unknown> }) => void }

/** Why nothing of this agent goes through the proxy, or null. */
function closed(own: AgentRulesState): string | null {
  const never = refusalOf(own, "NETWORK_EXTERNAL");
  if (never !== null || own.state !== "signed") return never;
  if (own.rules.actions.NETWORK_EXTERNAL !== undefined) return "The rules of this agent ask a person before it uses the network. AMC cannot ask one in its proxy, so nothing passes there.";
  return own.rules.dailyLimits.NETWORK_EXTERNAL === undefined ? null
    : "The rules of this agent allow only some uses of the network a day. AMC cannot count them in its proxy, so nothing passes there.";
}

function recorded(request: Request, reason: string | null, extra: Record<string, unknown>): string | null {
  if (reason === null) return null;
  const row = { auditType: "AGENT_RULES_REFUSED", severity: "HIGH", request_id: request.requestId, agentId: request.agentId, reason, ...extra };
  recordGatewayRefusal(request.logger, request.requestId, () => request.append({ eventType: "audit", payload: JSON.stringify(row), meta: { ...row, trustTier: "OBSERVED" } }));
  return reason;
}

/** Why this question to an AI company is not sent, or null. The refusal is written down. */
export const questionRefused = (request: Request): string | null => recorded(request, stopOf(readAgentRules(request.workspace, request.agentId)), {});
/** Why this request does not pass the proxy, or null. The refusal is written down. */
export const proxyRefused = (request: Request): string | null => recorded(request, closed(readAgentRules(request.workspace, request.agentId)), { proxyMode: true });
