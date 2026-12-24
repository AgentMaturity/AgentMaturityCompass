/**
 * Where the faster way of an AI may be used (src/llm/providers/fastWays.ts). It costs more, so a person chooses it for one
 * chat, an owner can switch it off in the signed .amc/ops-policy.yaml, and a limit in dollars rules it out. The runtime
 * checks every request again with {@link withinFast}.
 */
import { limitInDollars } from "../budgets/answerRoom.js";
import { loadOpsPolicy, verifyOpsPolicySignature } from "../ops/policy.js";
import { LlmCapabilityError } from "./adapter/providerCapabilities.js";
import { agentMarker } from "../vault/operatorContext.js";
import { asksFast, fastTimes, withFast, withoutFast } from "./providers/fastWays.js";

function ownerAllows(workspace: string): boolean {
  let allowed: boolean | undefined;
  try { allowed = loadOpsPolicy(workspace).opsPolicy.ais?.fastWay; } catch { return true; } // a session reads this file itself and stops there
  // Nobody knows whether the owner wrote this. The way costs more, so AMC does without it.
  return allowed === undefined || (allowed && verifyOpsPolicySignature(workspace).valid);
}

/** Why this AI cannot answer the faster way here, as a sentence, or null. */
export function whyNotFast(provider: string, model: string, workspace: string | undefined, agentId: string | undefined): string | null {
  if (fastTimes(provider, model) === null) return "This AI has no faster way that AMC can use.";
  if (workspace === undefined) return null;
  if (!ownerAllows(workspace)) return "The owner of this workspace does not allow the faster way.";
  return agentId !== undefined && limitInDollars(workspace, agentId)
    ? "This workspace has a limit in dollars. AMC does not know the price of the faster way well enough, so it does not use it." : null;
}

export class FastRefused extends LlmCapabilityError {
  constructor(words: string) { super("fast-way", "unsupported"); this.message = `${words} No request was sent.`; this.name = "FastRefused"; }
}

/** `--fast` in the terminal. A person types it for one chat or one question, and an agent that runs AMC cannot. */
export function fastByFlag(provider: string, options: { readonly model?: string | undefined; readonly agentId?: string | undefined; readonly workspace?: string | undefined; readonly baseUrl?: string | undefined }, params: Record<string, unknown>): Record<string, unknown> {
  const why = agentMarker() !== null ? "Only a person can choose the faster way."
    : options.baseUrl !== undefined ? "AMC knows the price of the faster way only at the company's own address."
    : options.model === undefined ? "Name the model with --model." : whyNotFast(provider, options.model, options.workspace, options.agentId ?? "default");
  if (why !== null) throw new Error(`--fast: ${why} No request was sent.`);
  return withFast(provider, params);
}

/** `fromRecord`: the wish stands in the signed record of a chat. A rule that came later slows the chat down there, or it ended. */
export function withinFast(workspace: string | undefined, agentId: string | undefined, provider: string, model: string, params: Record<string, unknown>, fromRecord = false): Record<string, unknown> {
  if (!asksFast(params)) return params;
  const why = whyNotFast(provider, model, workspace, agentId);
  if (why === null) return params;
  if (!fromRecord) throw new FastRefused(why);
  return withoutFast(params);
}
