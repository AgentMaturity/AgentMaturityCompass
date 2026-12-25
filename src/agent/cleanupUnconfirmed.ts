/**
 * The turn is over, but something that it started did not confirm its end: a tool's process, a helper, a tool server.
 * When the answer was written and recorded before that, it comes along, so that a caller can show it and still say that
 * AMC does not know how the rest ended.
 */
export class CleanupUnconfirmed<Outcome = unknown> extends Error {
  constructor(what: string, readonly answered: Outcome | undefined, options?: ErrorOptions) {
    super(`TOOL_OUTCOME_UNKNOWN: ${what}`, options);
    this.name = "CleanupUnconfirmed";
  }
}
