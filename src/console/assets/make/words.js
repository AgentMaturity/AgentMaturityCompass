// What AMC says when a write of an agent plan was refused. The one table of these sentences is ERROR_TEXT in a4Start.js.
import { explainError } from "../a4Start.js";
import { definiteNativeSubmissionRefusal } from "../nativeTaskSubmission.js";
import { isA4StorageHold } from "../a4StorageHold.js";

/** Did the server surely say no? Without a clear answer the same request must be sent again, never a new one. */
export const surelyRefused = (error, again = false) => definiteNativeSubmissionRefusal(error, again);

/** [what happened, what to do] for a person. */
export function refusal(error) {
  if (error?.status === 401) return ["You are signed out.", "Sign in, then press again. What you wrote stays here."];
  if (error?.code === "SECRET_IN_INPUT") return ["An answer looks like it holds a password or a key.", "AMC does not keep such words in a plan. Take them out, then save again."];
  if (isA4StorageHold(error)) return ["AMC cannot save anything new here now.", "The storage rules of this workspace stop it. Ask a workspace owner to check them, then try again."];
  if (error?.status === 429) return ["That was too fast for AMC.", "Wait a minute, then press again."];
  if (!error?.status || error.status === 408 || error.status >= 502 || error.code === "INVALID_RESPONSE") {
    return ["AMC does not answer.", "It is not clear whether this was saved. Try again: AMC does not do it twice."];
  }
  const { sentence, next } = explainError(error);
  return [sentence, next ?? ""];
}
