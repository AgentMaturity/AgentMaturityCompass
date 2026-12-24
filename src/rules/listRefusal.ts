/** Why AMC did not change the rules, or cannot read the signed list of tools. Every message is for a person. */
import type { VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";

export type ListRefusalCode = "RULES_CHANGED" | "RULES_NOT_TRUSTED" | "PLAN_FIXES_LIST" | "CONFIRM_WEAKER" | "NOTHING_TO_CHANGE" | "NOT_POSSIBLE" | "CHANGE_STOPPED";
export class ListRefusal extends Error {
  constructor(readonly code: ListRefusalCode, message: string, cause?: unknown) { super(message, { cause }); this.name = "ListRefusal"; }
}

/** Why AMC cannot use the list of tools here, and the way out. */
export function listNotTrusted(workspace: string, { signatureValid, signatureExists, reason }: VerifiedToolsConfigSnapshot = loadVerifiedToolsConfigSnapshot(workspace)): string {
  if (reason === "tools config missing" && !signatureExists) return "This folder has no list of tools yet, so an AI can use none. An owner makes one in a terminal: amc tools init.";
  if (signatureValid) return "AMC cannot read the list of tools. Correct .amc/tools.yaml, then sign it: amc tools sign.";
  return "Somebody changed the list of tools without a signature. AMC runs no tool until an owner has looked at .amc/tools.yaml and signed it: amc tools sign.";
}
