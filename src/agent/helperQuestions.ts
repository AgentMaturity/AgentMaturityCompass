/**
 * Helpers that ask, in a chat with a person (readingHelpers.ts). Three things that a chat with several of them needs:
 *
 * - While a person thinks about a question of a helper, the time of the answer and the time of that helper stand still.
 * - The chat hears of the question under the name of the helper, whatever tool call of the chat sent it out.
 * - One helper at a time may change files. The first one that wants to keeps this until it ends. Another one hears so at
 *   once, before a person is asked for nothing.
 */
import type { ActionClass } from "../types.js";
import type { SubagentRunContext } from "./subagentSpawn.js";
import type { AgentToolSeam } from "./toolSeam.js";

/** The question of a helper as the chat waits for it. `toolCallId` is the helper: it waits once, whatever it asks beside. */
export interface WaitsForPerson {
  raised(event: { readonly approvalRequestId: string; readonly toolCallId: string }): void;
  settled(toolCallId: string): void;
}

/** What createDriverRunner tells and asks for a helper of a chat. */
export interface HelpersThatAsk {
  asked(helper: SubagentRunContext, event: { readonly approvalRequestId: string; readonly toolCallId: string }): void;
  answered(helper: SubagentRunContext, toolCallId: string): void;
  /** `plain` runs a step without a question, `gated` asks first. */
  tools(helper: SubagentRunContext, plain: AgentToolSeam, gated: AgentToolSeam): AgentToolSeam;
  /** The helper is gone, and with it what it held. */
  ended(helper: SubagentRunContext): void;
}

/** Reading and looking something up on the web leave the folder as it is. */
const LEAVES_FILES: ReadonlySet<ActionClass> = new Set(["READ_ONLY", "NETWORK_EXTERNAL"]);
const ONE_AT_A_TIME = "One helper at a time may change files, and another helper does it now. Do not try again. Give back what you found and what should change.";

export function helpersThatAsk(waits: WaitsForPerson): HelpersThatAsk {
  const open = new Map<string, Map<string, string>>(); // helper -> its tool call -> the question
  let changes: string | undefined; // the helper that may change files now
  const tell = (helper: SubagentRunContext): void => {
    const id = helper.childSessionId, first = open.get(id)?.values().next().value;
    if (first === undefined) waits.settled(id); else waits.raised({ approvalRequestId: first, toolCallId: id });
    helper.personThinks?.(first !== undefined);
  };
  return {
    asked(helper, { approvalRequestId, toolCallId }) {
      const mine = open.get(helper.childSessionId) ?? new Map<string, string>();
      open.set(helper.childSessionId, mine.set(toolCallId, approvalRequestId));
      tell(helper);
    },
    answered(helper, toolCallId) { if (open.get(helper.childSessionId)?.delete(toolCallId)) tell(helper); },
    tools: (helper, plain, gated) => ({ ...gated, execute: request => {
      const kind = plain.actionClassOf?.(request.toolName, request.rawArguments) ?? null;
      if (kind !== null && LEAVES_FILES.has(kind)) return gated.execute(request);
      if (changes !== undefined && changes !== helper.childSessionId)
        return plain.execute({ ...request, refusedBeforeApproval: { stage: "guard", guardLabel: "one-helper-changes-files", reason: ONE_AT_A_TIME }, beforeEffect: () => ONE_AT_A_TIME });
      changes = helper.childSessionId;
      return gated.execute(request);
    } }),
    ended(helper) {
      if (changes === helper.childSessionId) changes = undefined;
      if (open.delete(helper.childSessionId)) waits.settled(helper.childSessionId);
    }
  };
}
