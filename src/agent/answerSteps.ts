/** How many steps an AI may take for one answer, wherever a person asks: on the page, in the terminal and in an editor. */
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import { sha256Hex } from "../utils/hash.js";
import type { CompactionConfig } from "./loopTypes.js";

export const USUAL_STEPS = 64;
export const MOST_STEPS = 256;
/** The number of work that names none and that no person watches, and of every chat before AMC had the larger one. */
export const CAREFUL_STEPS = 8;

/**
 * A recorded chat goes on with the number it began with. Its opening holds that number only inside a fingerprint, so each
 * number that AMC has used by itself is tried. Undefined: neither fits. The caller then takes the usual number, and the
 * check of the settings (assertSessionContinuationConfiguration) decides as always.
 */
export function recordedSteps(workspace: string, sessionId: string, field: "compositionDigest" | "policyDigest", digestWith: (steps: number) => string): number | undefined {
  try {
    const store = openSessionEventStore(workspace, undefined, { readOnly: true });
    try {
      const opened = store.readSessionEvents(sessionId)[0];
      if (opened?.event_type !== "session/open") return undefined;
      const recorded: unknown = (JSON.parse(evidenceWithOpenedMetadata(workspace, opened).meta_json) as Record<string, unknown>)[field];
      return [USUAL_STEPS, CAREFUL_STEPS].find(steps => digestWith(steps) === recorded);
    } finally { store.close(); }
  } catch { return undefined; } // The chat's own start reads the same record and says what is wrong with it.
}

/** The same for a chat of `amc agent-loop`, which holds the number in the fingerprint of its rules (policyDigestOf). */
export const recordedLoopSteps = (workspace: string, sessionId: string, compaction?: Partial<CompactionConfig>): number | undefined =>
  recordedSteps(workspace, sessionId, "policyDigest", steps => sha256Hex(JSON.stringify({ maxStepsPerTurn: steps, ...(compaction === undefined ? {} : { compaction }) })));
