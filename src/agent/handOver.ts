/**
 * `ask_user` in a chat of the console. It has the name and the arguments of the form in src/tools/builtin/askUserTool.ts,
 * and it does not wait: it records the questions in one signed NATIVE_QUESTION_READY row (the questions in the payload,
 * their digest in meta), and the next step boundary of that turn is vetoed, so the answer ends there. The page draws the
 * questions from that row (src/studio/handedOver.ts), and the reply of the person is the next message of the chat. No
 * code here can answer, and a reply is a message like any other: a change after it still asks for a yes.
 *
 * Like `plan_exit` it only writes into the record, so it does the same where the signed rules only simulate reads.
 */
import { commandsStay } from "../rules/commandsWanted.js";
import { ASK_USER_PARAMETERS, askedItems, COMMANDS_OFF_PARAMETERS, COMMANDS_OFF_WORDS } from "../tools/builtin/askUserTool.js";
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
 *  `commandsOff`: commands are off in this folder, so the AI may name the one that it needs, and the page offers the switch. */
export function handOver(commandsOff = false): HandOver {
  let asked = false;
  return {
    tool: (record) => defineTool({
      name: "ask_user",
      actionClass: "READ_ONLY",
      parameters: commandsOff ? COMMANDS_OFF_PARAMETERS : ASK_USER_PARAMETERS,
      description: "Ask the person up to four questions, with choices where they help. This answer ends after the call, "
        + "and the reply comes as the next message. A reply is not a permission. Never ask for passwords or keys." + (commandsOff ? COMMANDS_OFF_WORDS : ""),
      body: async (execution) => {
        const questions = askedItems(execution.arguments, commandsOff), needs = questions[0]!.command !== undefined;
        const stays = needs ? await commandsStay(execution.workspace) : null;
        if (stays !== null) return { ok: false, output: `Commands stay off here: ${stays} Go on without them, and tell the person what they can run themselves.` };
        if (asked) return { ok: false, output: "Your question already stands in front of the person. Ask everything in one call." };
        const text = JSON.stringify(questions);
        record({ eventType: "audit", payload: JSON.stringify({ questions }),
          meta: { auditType: QUESTION_READY_AUDIT, v: 1, callId: execution.callId, questionsSha256: sha256Hex(text), count: questions.length, ...(needs ? { needs: "commands" } : {}) } });
        asked = true;
        return { ok: true, output: needs ? "The person was asked whether commands may run here. This answer ends here. Their choice comes as the next message." : "Your question stands in front of the person. This answer ends here. The reply comes as the next message." };
      }
    }),
    preStep: (inner) => (input, next) => {
      if (input.step === 1) asked = false;
      return asked ? Promise.resolve({ kind: "reject", by: QUESTION_VETO }) : inner(input, next);
    }
  };
}
