/** How the record of a chat ends: sealed the regular way, handed to the chat that goes on in its place, or checked. */
import type { loadTrustContext } from "../trust/trustContext.js";
import { endYesesHere } from "./chatSmallChanges.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import type { nativeTaskReads } from "./nativeTaskReads.js";
import { NativeTaskServiceError, type NativeTaskView } from "./nativeTaskTypes.js";
import { verifyNativeTaskEvidence } from "./nativeTaskVerdict.js";

interface Parts extends Pick<ReturnType<typeof nativeTaskReads>, "refresh" | "settledRefresh" | "observedTrialClose"> {
  readonly workspace: string;
  readonly operatorTrust: () => ReturnType<typeof loadTrustContext>;
  readonly persist: (entry: Entry, patch: Partial<Pick<NativeTaskDescriptor, "closed" | "continuedBy">>) => void;
  readonly retireLease: (entry: Entry) => void;
  readonly view: (entry: Entry) => NativeTaskView;
}

export function nativeTaskSealing({ workspace, operatorTrust, persist, retireLease, view, refresh, settledRefresh, observedTrialClose }: Parts): {
  readonly seal: (entry: Entry) => Promise<void>;
  readonly endFor: (entry: Entry, continuedBy: string) => Promise<void>;
  readonly verifyEntry: (entry: Entry) => Promise<NativeTaskView>;
} {
  /** The chat takes no more messages, so what a person let run in it without a question ends now. One that AMC cannot end here allows nothing in a closed chat, and it is over after its hours. */
  const endYeses = (entry: Entry): Promise<void> => endYesesHere(workspace, entry.descriptor).catch(() => undefined);
  /** Ends the chat's process the regular way, which seals its record. */
  async function seal(entry: Entry): Promise<void> {
    if (!entry.client) return;
    await entry.client.close(); entry.client = undefined; entry.session = undefined; entry.processCleanupConfirmed = true;
    await endYeses(entry);
    if (await settledRefresh(entry) && entry.projection?.closed) persist(entry, { closed: true });
  }
  /** Another chat goes on in place of this one. Without a process it only stays released: resume, then verify, closes its record. */
  async function endFor(entry: Entry, continuedBy: string): Promise<void> {
    persist(entry, { continuedBy });
    if (!entry.client || entry.finishing || entry.state === "verifying") return endYeses(entry);
    entry.state = "verifying";
    try { await seal(entry); } finally { entry.state = entry.descriptor.closed ? "closed" : "released"; entry.projectionAt = 0; retireLease(entry); }
  }
  async function verifyEntry(entry: Entry): Promise<NativeTaskView> {
    if (entry.state === "verifying") return view(entry);
    if (entry.turn || entry.finishing || entry.state === "starting") throw new NativeTaskServiceError("VERIFY_BUSY", 409, "Wait for the active operation before verifying.");
    if (!entry.descriptor.sessionId) throw new NativeTaskServiceError("NO_SESSION", 409, "No native session was recorded to verify.");
    entry.state = "verifying";
    entry.pinOnlyMessage = undefined;
    try {
      await seal(entry);
      if (await observedTrialClose(entry)) persist(entry, { closed: true });
      const d = entry.descriptor, trust = operatorTrust();
      if ((d.trial?.practice || d.trial?.checksDigest) && d.closed && d.sessionId && !d.lastFailure)
        await (await import("./nativeTrialManifest.js")).finalizeReviewedTrial(workspace, d, trust);
      entry.projectionAt = 0; const verificationHead = refresh(entry) ? entry.projection?.storeHeadEventHash : undefined;
      // P0-51/P0-14: use the operator's trust, even for the anchored prefix of Studio's open gateway (nativeTaskVerdict.ts).
      const verdict = await verifyNativeTaskEvidence(workspace, entry.descriptor.sessionId, trust);
      entry.projectionAt = 0;
      const sameHead = refresh(entry) && verificationHead !== undefined && verificationHead === entry.projection?.storeHeadEventHash;
      const passed = verdict.verification !== "failed";
      // The verdict and finalization come from the verifier's one read; it counts only if the authenticated store head
      // was the same before and after that read. A writer appending meanwhile makes it fail, never pass, and says so beside any verdict (P0-62).
      entry.verification = !passed || !sameHead ? "failed" : verdict.verification;
      entry.verificationStoreHead = sameHead ? verificationHead : undefined;
      entry.verificationScope = verdict.scope;
      const missingPin = verdict.verificationReason === "MONITOR_PIN_REQUIRED" && verdict.error;
      if (sameHead && missingPin) entry.pinOnlyMessage = missingPin;
      // Keep pin instructions apart from cleanup failures. A later read may withdraw the instruction.
      entry.error = sameHead ? (missingPin ? null : verdict.error) : [missingPin ? "The signer could not be confirmed." : verdict.error, "Recorded history changed during verification. Refresh and explicitly verify the current snapshot; the earlier verdict is not current."].filter(Boolean).join(" ");
    } catch { entry.verification = "failed"; entry.error = "Cold native verification did not complete. No verified result is claimed."; }
    finally { entry.state = entry.descriptor.closed ? "closed" : "released"; entry.projectionAt = 0; retireLease(entry); }
    return view(entry);
  }
  return { seal, endFor, verifyEntry };
}
