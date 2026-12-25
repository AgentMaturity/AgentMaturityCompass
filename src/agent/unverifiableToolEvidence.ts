const UNVERIFIABLE_STATES = {
  missing: "is not in the ledger and no session writer was passed",
  sealed: "is already sealed in the ledger and no session writer was passed",
  writer_unusable: "has a session writer that can no longer append",
  write_failed: "lost a row: a write failed after a tool body ran, so this toolset refuses every later call"
} as const;

/**
 * Evidence this toolset cannot write verifiably (P1-78), so the call is refused before its body: a writer-less toolset
 * whose session the ledger does not hold open, a writer that can no longer append, or, after any failed write, every
 * later call (an in-flight effect whose row was lost cannot be undone, so the toolset fails instead of continuing).
 * Pass the session writer, or start the session in the ledger before the toolset records into it and seal it after.
 */
export class UnverifiableToolEvidence extends Error {
  readonly code = "UNVERIFIABLE_TOOL_EVIDENCE";
  constructor(readonly sessionId: string, readonly state: keyof typeof UNVERIFIABLE_STATES, cause?: unknown) {
    super(`UNVERIFIABLE_TOOL_EVIDENCE: session ${sessionId} ${UNVERIFIABLE_STATES[state]}`
      + `${cause === undefined ? "" : ` (${cause instanceof Error ? cause.message : String(cause)})`}`, cause === undefined ? undefined : { cause });
    this.name = "UnverifiableToolEvidence";
  }
}
