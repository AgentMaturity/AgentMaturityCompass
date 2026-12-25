/** The number of steps that a chat began with, read from its record. */
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import { sha256Hex } from "../utils/hash.js";
import type { CompactionConfig } from "./loopTypes.js";
import { CAREFUL_STEPS, EARLIER_STEPS, USUAL_STEPS } from "./answerSteps.js";

/**
 * A recorded chat goes on with the number it began with. Its opening holds that number only inside a fingerprint, so each
 * number that AMC has used by itself is tried. Undefined: none fits. The caller then takes the usual number, and the
 * check of the settings (assertSessionContinuationConfiguration) decides as always.
 */
export function recordedSteps(workspace: string, sessionId: string, field: "compositionDigest" | "policyDigest", digestWith: (steps: number) => string): number | undefined {
  try {
    const store = openSessionEventStore(workspace, undefined, { readOnly: true });
    try {
      const opened = store.readSessionEvents(sessionId)[0];
      if (opened?.event_type !== "session/open") return undefined;
      const recorded: unknown = (JSON.parse(evidenceWithOpenedMetadata(workspace, opened).meta_json) as Record<string, unknown>)[field];
      return [USUAL_STEPS, EARLIER_STEPS, CAREFUL_STEPS].find(steps => digestWith(steps) === recorded);
    } finally { store.close(); }
  } catch { return undefined; } // The chat's own start reads the same record and says what is wrong with it.
}

/** The same for a chat of `amc agent-loop`, which holds the number in the fingerprint of its rules (policyDigestOf). */
export const recordedLoopSteps = (workspace: string, sessionId: string, compaction?: Partial<CompactionConfig>): number | undefined =>
  recordedSteps(workspace, sessionId, "policyDigest", steps => sha256Hex(JSON.stringify({ maxStepsPerTurn: steps, ...(compaction === undefined ? {} : { compaction }) })));
