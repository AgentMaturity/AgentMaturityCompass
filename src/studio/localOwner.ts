/** A step AMC did not take, in words for the person who asked for it. Nothing was changed when it is thrown. */
export class StepRefusal extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 423 | 429, readonly code: string, message: string, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = "StepRefusal";
  }
}

/**
 * The owner who signed in at this computer, for a step that asks for their password once more. Studio makes it from the
 * request's own session (localOwner in studioEsignRoutes.ts); the body of a request never says who somebody is.
 */
export interface LocalOwner {
  /** Of the account. A name can be given to somebody else later; an id is never used again. */
  readonly userId: string;
  readonly username: string;
  /**
   * Refuses a wrong password, or too many of them, with a StepRefusal. `about` names the step in the record of a wrong try;
   * `nothing` is the sentence that says what did not happen.
   */
  confirm(password: string, step: { readonly about: string; readonly nothing: string }): Promise<void>;
}

/** A yes counts only for the bytes the person read. The same words wherever they are other bytes now. */
export const changedMeanwhile = (code: string): StepRefusal => new StepRefusal(409, code, "It changed while you were reading. Open it again.");
