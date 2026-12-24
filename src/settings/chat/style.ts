import type { ChatOptions } from "./option.js";

const ANY = ["normal", "short", "thorough", "explains", "teaches", "formal", "asks"] as const;

/** The words of a style go into the instruction of the chat (src/studio/nativeTaskLaunch.ts), so no option of its program changes. */
export const STYLE: ChatOptions = {
  "chat.style": {
    takes: ({ ownInstruction }) => ownInstruction === true
      ? { values: [], known: [], needs: "normal", why: "This agent keeps its own instruction." } : { values: ANY, known: ANY, why: "" },
    program: () => ({})
  }
};
