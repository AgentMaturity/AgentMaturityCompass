/** The driver provides a code, including extended codes. Never infer a lock from a provider's words. */
export function recordsBusy(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  try {
    const code: unknown = Object.getOwnPropertyDescriptor(error, "code")?.value;
    return typeof code === "string" && /^SQLITE_(?:BUSY|LOCKED)(?:_[A-Z]+)*$/.test(code);
  } catch { return false; }
}

export const RECORDS_BUSY = "AMC_RECORDS_BUSY";
export const BUSY_AT_START = "AMC_RECORDS_BUSY_BEFORE_SEND";
const writing = "Another program is writing to this folder's records.";
export const busyGuidance = {
  [RECORDS_BUSY]: [writing, "Your question may already have gone to the AI. Look on the page Evidence first. Try again when the other program finishes."],
  [BUSY_AT_START]: [`${writing} For this request, AMC sent nothing to an AI.`, "Try again when the other program finishes."]
} as const;
export function busyWords(code: keyof typeof busyGuidance): string {
  return busyGuidance[code].join(" ");
}
