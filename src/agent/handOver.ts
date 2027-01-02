/**
 * `ask_user` in a chat of the console. It has the name and the arguments of the form in src/tools/builtin/askUserTool.ts,
 * and it does not wait: it records the questions in one signed NATIVE_QUESTION_READY row (the questions in the payload,
 * their digest in meta), and the next step boundary of that turn is vetoed, so the answer ends there. The page draws the
 * questions from that row (src/studio/handedOver.ts), and the reply of the person is the next message of the chat. No
 * code here can answer, and a reply is a message like any other: a change after it still asks for a yes.
 *
 * Like `plan_exit` it only writes into the record, so it does the same where the signed rules only simulate reads.
 */
import { staysClosed } from "../rules/commandsWanted.js";
import { askedItems, askParameters, needOf, needWords, type Need } from "../tools/builtin/askUserTool.js";
import type { PlanReadyRecorder } from "../tools/builtin/planExitTool.js";
import { defineTool } from "../tools/toolRegistry.js";
import type { ToolDefinition } from "../tools/toolTypes.js";
import { sha256Hex } from "../utils/hash.js";
import type { LoopHooks } from "./loopTypes.js";

export const QUESTION_READY_AUDIT = "NATIVE_QUESTION_READY";
/** The vetoing party a `loop/veto` row names when an answer ends after a question. */
const QUESTION_VETO = "question";

export interface HandOver {
  readonly tool: (record: PlanReadyRecorder) => ToolDefinition;
  readonly preStep: (inner: LoopHooks["preStep"]) => LoopHooks["preStep"];
}

/** One per session object. The mark lives in memory, because reading the whole record before each step gets slow in a long chat.
 *  `needs`: what the AI may name instead of a question, because it is closed in this folder. The page then offers to open it. `hasWeb`: this chat has web_fetch. `hasFolders`: it has folder_read. */
export function handOver(needs: readonly Need[] = [], hasWeb = false, hasFolders = false): HandOver {
  let asked = false;
  return {
    tool: (record) => defineTool({
      name: "ask_user",
      actionClass: "READ_ONLY",
      parameters: askParameters(needs),
      description: "Ask the person up to four questions, with choices where they help. This answer ends after the call, "
        + "and the reply comes as the next message. A reply is not a permission. Never ask for passwords or keys." + needWords(needs),
      body: async (execution) => {
        const typed = askedItems(execution.arguments, needs), questions = typed[0]!.folder === undefined ? typed
          : (await import("../rules/openFolders.js")).folderWish(execution.workspace, execution.agentId, typed[0]!, hasFolders);
        if (typeof questions === "string") return { ok: false, output: `AMC did not ask the person. ${questions}` };
        const need = needOf(questions[0]!);
        const stays = await staysClosed(execution.workspace, questions[0]!, hasWeb);
        if (stays !== null) return { ok: false, output: `AMC did not ask the person. ${stays}` };
        if (asked) return { ok: false, output: "Your question already stands in front of the person. Ask everything in one call." };
        const text = JSON.stringify(questions);
        record({ eventType: "audit", payload: JSON.stringify({ questions }),
          meta: { auditType: QUESTION_READY_AUDIT, v: 1, callId: execution.callId, questionsSha256: sha256Hex(text), count: questions.length, ...(need === undefined ? {} : { need }) } });
        asked = true;
        return { ok: true, output: need !== undefined ? "The person was asked whether to open this here. This answer ends here. Their choice comes as the next message." : "Your question stands in front of the person. This answer ends here. The reply comes as the next message." };
      }
    }),
    preStep: (inner) => (input, next) => {
      if (input.step === 1) asked = false;
      return asked ? Promise.resolve({ kind: "reject", by: QUESTION_VETO }) : inner(input, next);
    }
  };
}
