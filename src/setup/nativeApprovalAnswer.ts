/**
 * The letter that answers an approval at the chat terminal: typed on an empty line, then Enter. It counts only when the
 * submitted line is exactly one of the letters of the question and that key and the Enter were the only keys since the prompt could be read. Text typed before
 * the prompt is cleared; a key in the first moment after the prompt appears, any second key (a typo and its correction
 * too), a bracketed paste, and a key and Enter that arrive in one read (a plain paste) each spoil the answer. A spoiled
 * answer and any other word are no answer: the question comes again, three times at most, and only Esc, Ctrl-C or the end
 * of that stops the turn. No timing on the key itself decides anything.
 */
import type { Interface } from "node:readline";

/** Keys this soon after the prompt is drawn were typed before it could be read. */
const SETTLE_MS = 300;
const PASTE_ON = "\u001b[?2004h";
const PASTE_OFF = "\u001b[?2004l";

type KeyInfo = { name?: string } | undefined;

export interface ApprovalAnswerOptions {
  readonly terminal: Interface;
  /** The stream the line editor reads (it emits "keypress"). */
  readonly input: NodeJS.EventEmitter;
  readonly output: { write(text: string): unknown };
  /** Asks at the line editor; resolves with the submitted line, or null when the signal aborts. */
  readonly question: (prompt: string, signal: AbortSignal) => Promise<string | null>;
  readonly settleMs?: number;
}

/** How often the question comes again after something that is no answer. */
const AGAIN = 3;

/** One of `letters`, or null (Esc, Ctrl-C, abort, no answer after AGAIN more questions): the caller treats null as stopping the turn. */
export async function readApprovalAnswer<Letter extends string = "y" | "n">(options: ApprovalAnswerOptions, prompt: string, signal: AbortSignal,
  letters: readonly Letter[] = ["y", "n"] as unknown as readonly Letter[]): Promise<Letter | null> {
  const choice = `${letters.slice(0, -1).join(", ")} or ${letters.at(-1)}`;
  for (let asked = 0, before = ""; asked <= AGAIN && !signal.aborted; asked++) {
    const said = await readOnce(options, before + prompt, signal, letters);
    if (said === null || said.letter !== undefined) return said?.letter ?? null;
    before = `${said.early ? "Too early. Read the request, then type" : "AMC did nothing yet. Type"} ${choice} on its own, then Enter.\n`;
  }
  return null;
}

/** One question. Null: the person ended it. Without a letter: something came that is no answer, `early` when it came before the prompt could be read. */
function readOnce<Letter extends string>(options: ApprovalAnswerOptions, prompt: string, signal: AbortSignal, letters: readonly Letter[]): Promise<{ letter?: Letter; early: boolean } | null> {
  const { terminal, input, output } = options;
  let keys = 0, spoiled = false, early = false, stopped = false, sameRead = false, armedAt = Number.POSITIVE_INFINITY;
  const onKey = (_text: string | undefined, info: KeyInfo) => {
    if (Date.now() < armedAt) early = true;
    if (info?.name === "return" || info?.name === "enter") { if (sameRead) spoiled = true; return; }
    keys += 1;
    if (info?.name === "paste-start" || info?.name === "paste-end" || early) spoiled = true;
    if (info?.name === "escape") { stopped = true; if (!signal.aborted) terminal.write("\r"); return; }
    // Keys from one read are emitted before the event loop turns; an Enter in the same read as a key is a paste.
    sameRead = true;
    setImmediate(() => { sameRead = false; });
  };
  output.write(PASTE_ON);
  terminal.write(null, { ctrl: true, name: "u" });
  terminal.write(null, { ctrl: true, name: "k" });
  input.on("keypress", onKey);
  const asked = options.question(prompt, signal);
  armedAt = Date.now() + (options.settleMs ?? SETTLE_MS);
  return asked.then((line) => {
    if (line === null || stopped) return null;
    const letter = letters.find((one) => one === line.toLowerCase());
    return letter === undefined || spoiled || keys !== 1 ? { early } : { letter, early };
  }, () => null).finally(() => {
    input.removeListener("keypress", onKey);
    output.write(PASTE_OFF);
  });
}
