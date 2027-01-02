/**
 * A chat as one file with every word, for somebody who checks it: what `amc session export --include-content` writes and
 * `amc session verify-export` reads. The words lie locked on the disk of this computer. The person who saves the file has
 * read that they stand in it in clear, so AMC opens them here. A folder whose rules keep the record encrypted has no such file.
 */
import { buildSessionExport, exportedContent, SessionKeptEncrypted } from "../observability/sessionExport.js";
import { renderSessionExportHtml } from "../observability/sessionExportHtml.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

export interface ChatFile {
  readonly text: string;
  /** The person hands it over on another way than the file. */
  readonly fingerprint: string;
  /** Parts with a hidden key or a very long text that was shortened. The check cannot compare these with the record. */
  readonly cut: number;
  /** Parts whose words AMC could not read. */
  readonly missing: number;
}

const refuse = (code: string, message: string): never => { throw new NativeTaskServiceError(code, 409, message); };

export function chatFile(workspace: string, sessionId: string, as: "html" | "json"): ChatFile {
  try {
    const doc = buildSessionExport({ workspace, sessionId, includeContent: true, decryptContent: true }), { read, missing, cut } = exportedContent(doc);
    if (read === 0) return refuse("SAVE_UNREADABLE", "AMC cannot read the words of this chat now, so it saved nothing. They were deleted, or the vault is locked.");
    // The check takes the JSON only in exactly this form.
    return { text: as === "json" ? JSON.stringify(doc, null, 2) : renderSessionExportHtml(doc), fingerprint: doc.monitorKeyFingerprint, cut, missing };
  } catch (error) {
    if (error instanceof SessionKeptEncrypted) return refuse("SAVE_ENCRYPTED", "The rules of this folder keep its record encrypted, so AMC writes no file with the words. You can save the chat as text, or the signed record without the words.");
    if (error instanceof SessionHistoryRefused) return refuse("SAVE_UNCHECKED", error.code === "CHANGED" ? "An answer is being written. Try again when it is complete."
      : "The record of this chat did not pass its checks, so AMC saved nothing. Type: amc doctor");
    throw error;
  }
}
