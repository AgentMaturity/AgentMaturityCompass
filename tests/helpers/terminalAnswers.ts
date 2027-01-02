import { PassThrough } from "node:stream";
import { vi } from "vitest";

/** What a question throws after Ctrl+C, and what AMC says then. */
export const unanswered = (): Error => Object.assign(new Error("User force closed the prompt with SIGINT"), { name: "ExitPromptError" });
export const UNANSWERED = "You did not answer the question, so AMC stopped here.";

/**
 * A person at a terminal: each question that ends in "Type yes …:" gets the next answer, and none is typed before its question
 * stands there. `vi.restoreAllMocks()` takes the terminal away again.
 */
export function answerAtTerminal(answers: readonly string[]): { readonly asked: () => number; readonly said: () => string } {
  const input = Object.assign(new PassThrough(), { isTTY: true }), left = [...answers];
  let asked = 0, said = "";
  vi.spyOn(process, "stdin", "get").mockReturnValue(input as never);
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
    const text = String(chunk); said += text;
    // readline writes its prompt again when it draws the line, so only the first time counts.
    if (/Type yes,? [^:]*: $/.test(text) && !text.startsWith("\u001b") && left.length + asked === answers.length) {
      asked++;
      const answer = left.shift();
      if (answer === undefined) input.end(); else setImmediate(() => input.write(`${answer}\n`));
    }
    return true;
  }) as never);
  return { asked: () => asked, said: () => said };
}
