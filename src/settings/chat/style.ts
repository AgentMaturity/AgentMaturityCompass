import type { ChatOptions } from "./option.js";

const ANY = ["normal", "short", "thorough", "explains", "teaches", "formal", "asks", "own"] as const;

/** The words of a ready way go into the instruction of the chat (src/studio/nativeTaskLaunch.ts), so no option of its program
 * changes. The person's own way goes along with what AMC knows about them (src/you/ownWay.ts). */
export const STYLE: ChatOptions = {
  "chat.style": {
    takes: ({ ownInstruction }) => ownInstruction === true
      ? { values: [], known: [], needs: "normal", why: "This agent keeps its own instruction." } : { values: ANY, known: ANY, why: "" },
    program: () => ({})
  }
};
