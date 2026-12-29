/** A question that ended without an answer, as after Ctrl+C. */
export function promptAborted(error: unknown): boolean {
  return error instanceof Error && (error.name === "ExitPromptError" || /User force closed the prompt/i.test(error.message));
}

/**
 * Safely extract an error message from an unknown thrown value.
 * Use in catch blocks instead of `catch (e: any) { e.message }`.
 */
export function toErrorMessage(err: unknown): string {
  // It says no more than that AMC stopped, because an earlier answer of the same command may have changed something.
  if (promptAborted(err)) return "You did not answer the question, so AMC stopped here.";
  if (err instanceof Error) {
    // CLI-28: a missing path reached people as "ENOENT: no such file or directory, open '/x'".
    const missing = /^ENOENT: no such file or directory, \w+ '(.+)'$/.exec(err.message);
    return missing ? `The file or folder ${missing[1]} does not exist. Check the path and try again.` : err.message;
  }
  if (typeof err === "string") return err;
  return String(err);
}

/**
 * Validate a string value against an array of allowed values.
 * Returns the narrowed type or throws with an actionable error.
 */
export function validateOption<T extends string>(
  value: string,
  allowed: readonly T[],
  optionName: string
): T {
  if (allowed.includes(value as T)) return value as T;
  throw new Error(`Invalid ${optionName}: "${value}". Must be one of: ${allowed.join(", ")}`);
}

/**
 * Runs `run`, then `cleanup`, on success and on failure. A cleanup error never hides the original failure: when both
 * fail, the error names both (the original is its cause). After a success, a cleanup error is reported as itself.
 */
export async function withCleanup<T>(run: () => Promise<T>, cleanup: () => void): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (error) {
    try { cleanup(); } catch (cleanupError) {
      throw new Error(`${toErrorMessage(error)}; cleaning up afterwards also failed: ${toErrorMessage(cleanupError)}`, { cause: error });
    }
    throw error;
  }
  cleanup();
  return result;
}
