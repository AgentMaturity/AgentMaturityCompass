/** What a chat waits for after an answer that ended with a plan or a question (src/studio/handedOver.ts), or "". Only
 *  these words: what the plan or the question says stands in the chat itself. */
export function asksLine({ handed, archived, state, continuedBy } = {}) {
  if (!handed || handed.answered || handed.unconfirmed || archived || continuedBy || state === "closed") return "";
  return handed.kind === "plan" ? "has a plan for you" : "asks you something";
}
