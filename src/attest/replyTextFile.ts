import { escapeTerminalControls } from "../utils/terminalEscape.js";

export const replyFileLimit = 65_536;

/** Check the original bytes. Treat CRLF as one visible line break but keep both bytes. */
export function readReplyText(bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > replyFileLimit) return;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const display = text.replaceAll("\r\n", "\n");
    if (text.trim() && !text.startsWith("\ufeff") && escapeTerminalControls(display) === display) return text;
  } catch { /* Invalid UTF-8 cannot establish a text match. */ }
  return;
}

/** Keep masked text masked. Offer a file only when its bytes match the recorded reply. */
export async function exactReplyBytes(text: unknown, expected?: string) {
  if (typeof text !== "string" || !expected || !globalThis.crypto?.subtle) return;
  const bytes = new TextEncoder().encode(text);
  if (readReplyText(bytes) !== text) return;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") === expected) return bytes;
  return;
}
