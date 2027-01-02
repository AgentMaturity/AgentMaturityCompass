import { mentionsRecord } from "../../a4/draftEvidenceId.js";

export { mentionsRecord };

/** Pass `canSaveRecord` only where the page offers a working control for the signed record of this run. */
export function recordWarning(text: string, canSaveRecord = false) {
  if (!mentionsRecord(text)) return "";
  return `<p class="try-warn" role="status"><strong>This reply contains what looks like an AMC evidence ID.</strong> AMC supplied no evidence IDs for this example and has not looked this one up in the AMC ledger. Check where it came from before using the reply.${canSaveRecord ? " You can still save the signed record of this run." : ""}</p>`;
}
