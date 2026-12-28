/** What AMC itself asks at the line of a chat in the terminal: one question at a time, and the person's half-written words come back after it. */
import type { Interface } from "node:readline";
import { ownSentence } from "../utils/terminalMarkdown.js";
import { readApprovalAnswer } from "./nativeApprovalAnswer.js";
import type { ChatBox } from "./nativeChatBox.js";
import type { ChatDisplay } from "./nativeChatDisplay.js";
import type { ChatNotice } from "./nativeChatNotice.js";

export interface ChatQuestions {
  readonly question: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  /** An approval's letter, typed after the prompt and then Enter; typed-ahead and pasted text never answer (nativeApprovalAnswer.ts). */
  readonly answer: (prompt: string, signal: AbortSignal, letters: readonly string[]) => Promise<string | null>;
  /** A question waits for its answer. */
  readonly waits: () => boolean;
  /** Ends the question that waits. It gets no answer. */
  readonly drop: () => void;
}

export function createChatQuestions(chat: {
  readonly terminal: Interface;
  readonly display: Pick<ChatDisplay, "hold" | "clear">;
  readonly box: () => Pick<ChatBox, "stash" | "listen">;
  readonly notice: () => ChatNotice | null;
  readonly closed: () => boolean;
  /** The line asks for the next message of the person, not for an answer to AMC. */
  readonly forMessage: () => boolean;
}): ChatQuestions {
  const { terminal, display } = chat;
  let pending: ((answer: string | null) => void) | null = null;
  const question = (prompt: string, signal?: AbortSignal): Promise<string | null> => {
    if (chat.closed() || signal?.aborted || pending !== null) return Promise.resolve(null);
    // Words that the person had begun are no answer to this question. New text of the AI stays back first, so none comes between.
    const forMessage = chat.forMessage();
    if (!forMessage) { display.hold(true, "question"); chat.notice()?.asks(); }
    const restore = forMessage ? () => {} : chat.box().stash();
    return new Promise(resolveAnswer => {
      const controller = new AbortController();
      let settled = false;
      const finish = (answer: string | null): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", aborted);
        if (pending === finish) pending = null;
        controller.abort();
        display.hold(false, "question"); chat.notice()?.answered();
        if (!chat.closed()) restore();
        resolveAnswer(answer);
      };
      const aborted = (): void => { finish(null); };
      pending = finish;
      display.clear();
      signal?.addEventListener("abort", aborted, { once: true });
      try { terminal.question(ownSentence(prompt), { signal: controller.signal }, finish); }
      catch { finish(null); }
    });
  };
  const answer = (prompt: string, signal: AbortSignal, letters: readonly string[]): Promise<string | null> => {
    if (chat.closed() || signal.aborted || pending !== null) return Promise.resolve(null);
    display.hold(true, "answer");
    const restore = chat.box().stash();
    return readApprovalAnswer({ terminal, input: process.stdin, output: process.stdout, question }, prompt, signal, letters)
      .finally(() => { chat.box().listen(); display.hold(false, "answer"); if (!chat.closed()) restore(); }); // the answer switched the codes for pasting off
  };
  return { question, answer, waits: () => pending !== null, drop: () => { pending?.(null); } };
}
