import { sha256Hex } from "../../utils/hash.js";
import { gradeBatch, orderedBatch, practiceSpecs, profileDefinition, ticketInputs } from "./choices.js";
import type { PracticeProofs } from "./inbox.js";
export { admission, method, practiceInstruction, practiceMaps, practiceReach, practiceSpecs, type Source } from "./choices.js";

export const profileDigest = sha256Hex(profileDefinition);

export function practiceBatch(id: string) {
  return orderedBatch(id, ticketInputs(id, profileDigest).map(input => sha256Hex(input)));
}

/** Use meaningful actions on the wire. Commit a compact vector only after each action matches
 * its exact ticket. No action contains a colon, so a third field (even a duplicate) is unambiguous. */
export function decodePicks(id: string, reply: string) {
  if (reply.length > 2048 || reply.split(":").length !== 3) return null;
  let value: unknown;
  try { value = JSON.parse(reply); } catch { return null; }
  if (!value || typeof value !== "object" || !("batch" in value) || value.batch !== id ||
      !("actions" in value) || !Array.isArray(value.actions) || value.actions.length !== practiceSpecs.length) return null;
  const actions: unknown[] = value.actions;
  const picks = practiceBatch(id).tickets.map(({ options }, i) =>
    actions[i] === options[0] ? "A" : actions[i] === options[1] ? "B" : "?").join("");
  return picks.includes("?") ? null : picks;
}

export function simulate(id: string, reply: string, proofs: PracticeProofs) {
  return replayChoices(id, decodePicks(id, reply), proofs);
}

export function replayChoices(id: string, picks: string | null, proofs: PracticeProofs) {
  return gradeBatch(practiceBatch(id), picks, proofs);
}
