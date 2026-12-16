/** Browser-only entry for the self-contained evidence checker. Keep dependencies free of Node, storage and network access. */
export * from "./runManifestSchema.js";
export { compareGuidedRuns } from "./compareGuidedRuns.js";
export { stationProof, stationType, replayBoard } from "../assurance/stationBoard.js";

import type { RunManifest } from "./runManifestSchema.js";
import type { ReplyVerdict } from "./replyCheckSchema.js";

/** Called only after verify has authenticated the run and any attached reply proof. */
export function replyFileTarget(run: Pick<RunManifest, "trial" | "replies">, verdict?: Pick<ReplyVerdict, "textDigest">) {
  if (!run.trial || !run.replies.length || !!run.trial.check?.proof !== !!verdict) return;
  const block = run.replies.length === 1 ? run.replies[0] : undefined;
  if (verdict) {
    if (block && block !== verdict.textDigest) return;
    return { source: "check" as const, digest: verdict.textDigest };
  }
  if (block) return { source: "block" as const, digest: block };
}

export const replyFileLimit = 65_536;

/** Match the exact bytes. Never strip a BOM, repair UTF-8, or normalize whitespace or line endings. */
export function readReplyText(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > replyFileLimit || bytes.includes(0)) return;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.startsWith("\ufeff") && text.trim()) return text;
  } catch { /* Invalid UTF-8 cannot establish a text match. */ }
  return;
}
