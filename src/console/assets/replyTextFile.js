export const replyFileLimit = 65_536;

/** Match the exact bytes. Never strip a BOM, repair UTF-8, or normalize whitespace or line endings. */
export function readReplyText(bytes) {
  if (!bytes.length || bytes.length > replyFileLimit || bytes.includes(0)) return;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.startsWith("\ufeff") && text.trim()) return text;
  } catch { /* Invalid UTF-8 cannot establish a text match. */ }
  return;
}


/** Keep masked text masked. Offer a file only when its bytes match the recorded reply. */
export async function exactReplyBytes(text, expected) {
  if (typeof text !== "string" || !expected || !globalThis.crypto?.subtle) return;
  const bytes = new TextEncoder().encode(text);
  if (readReplyText(bytes) !== text) return;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") === expected) return bytes;
  return;
}
