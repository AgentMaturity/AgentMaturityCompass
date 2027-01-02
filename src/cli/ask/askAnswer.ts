/**
 * What `amc ask` shows of a run. It reads the lines of `agent-loop run --output-format stream-json` and keeps the text
 * after the last step: words that an AI writes before it uses a tool are not the answer.
 */
import { relative, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { startLine } from "../../workspaces/knownFolders.js";
import { LOADS_AFTER_MS, programAwayWords, programHere, unknownAiWords } from "../../llm/programAway.js";
import { STUB_PROVIDER_ID } from "../../agent/stubProvider.js";
import { aiAsTyped, aiInWords, type AskAi } from "./askAi.js";
import { ENDED, NO_ANSWER_BY_AI, NOTHING_CHANGED, PROBLEMS } from "./askWords.js";

/** Then no AI had an answer to finish. */
const NOTHING_SENT = /\b(?:(?:AMC|it) sen(?:t|ds) nothing|nothing was sent)\b/;

/** The two outputs of the command. Only the answer goes to `write`. */
export interface AskOutput {
  readonly write: (text: string) => void;
  readonly error: (line: string) => void;
  /** Somebody reads along: the words show while they come. */
  readonly live: boolean;
}

export interface AskResult { readonly exitCode: number; readonly record: string | null; readonly ended: string | null; readonly answer: string | Readonly<Record<string, unknown>>; readonly usage: unknown }

/** `--json`: one object, also when AMC refuses. `check` is the command that checks the record, `note` what a person has to know. */
export function askJson(typedIn: string, ai: AskAi | null, result: AskResult | null, refusal?: string, note: string | null = null): string {
  const record = result?.record ?? null;
  return `${JSON.stringify({
    answer: refusal === undefined ? result?.answer ?? null : null, ended: result?.ended ?? null, exitCode: result?.exitCode ?? 1, record,
    check: record === null ? null : checkCommand(typedIn, record), ai: ai === null ? null : aiAsTyped(ai), usage: result?.usage ?? null, note,
    ...(refusal === undefined ? {} : { refusal })
  })}\n`;
}

/** A command typed in the original folder. If its name has hidden signs, the move is only up or into AMC or AMC-workspace. */
function checkCommand(typedIn: string, record: string): string | null {
  const folder = process.cwd();
  const start = folder === typedIn ? "amc" : startLine(folder) ?? startLine(`.${sep}${relative(typedIn, folder)}`);
  return start === null ? null : `${start} session check ${record}`;
}

export function checkInWords(typedIn: string, record: string): string {
  const short = record.slice(0, 8);
  return checkCommand(typedIn, short) ?? `In the folder of the record, type amc session check ${short}`;
}

/** The line below an answer: where it is recorded, who wrote it, and how to check it. */
export function recordLines(ai: AskAi, record: string, typedIn = process.cwd()): string {
  return `Record ${record.slice(0, 8)}, ${aiInWords(ai)}. Check it: ${checkInWords(typedIn, record)}${ai.provider === STUB_PROVIDER_ID ? `\n${NO_ANSWER_BY_AI}` : ""}`;
}

interface RunLine {
  readonly type?: unknown; readonly sessionId?: unknown; readonly text?: unknown; readonly truncated?: unknown; readonly mismatch?: unknown; readonly notice?: unknown;
  readonly message?: unknown; readonly summary?: unknown; readonly exitCode?: unknown; readonly usage?: unknown;
  readonly endings?: readonly { readonly reason?: unknown }[]; readonly diagnostics?: unknown;
  readonly code?: unknown; readonly attempt?: unknown; readonly decision?: unknown;
  readonly update?: { readonly sessionUpdate?: unknown; readonly content?: { readonly text?: unknown } | readonly { readonly content?: { readonly text?: unknown } }[] };
}
/** How a tool's result begins its reason when AMC only played the step through (src/tools/guards/actionPolicyGuard.ts). */
const PLAYED_THROUGH = "\nsimulated, not executed: ";
const text = (value: unknown): string | null => typeof value === "string" ? value : null;

export class AskAnswer {
  private parts: string[] = [];
  private shown = "";
  private cut = false;
  private record: string | null = null;
  private last: RunLine | null = null;
  private problem: string | null = null;
  private refusal: string | null = null;
  private playedThrough = false;
  private slow: NodeJS.Timeout | undefined;
  constructor(private readonly out: AskOutput) {}

  get started(): boolean { return this.record !== null; }
  /** The reason when the run ended without a result, empty when it gave none. */
  get refused(): string | null { return this.last === null ? this.refusal ?? "" : null; }

  /** Somebody who reads along hears once what AMC waits for, when an AI on this computer still loads. */
  waitsFor(provider: string): void {
    const program = programHere(provider);
    if (this.out.live && program !== null) this.slow = setTimeout(() => { this.out.error(`Waiting for the AI. ${program} may still be loading it.`); }, LOADS_AFTER_MS).unref();
  }

  line(raw: string): void {
    const line = JSON.parse(raw) as RunLine;
    if (["retry", "text_delta", "update", "error", "result"].includes(line.type as string)) clearTimeout(this.slow);
    if (line.type === "system") this.record = text(line.sessionId);
    else if (line.type === "retry" && line.decision === "retry" && this.out.live) this.out.error(`The AI gave no answer. AMC asks again, try ${Number(line.attempt) + 1}.`);
    else if (line.type === "text_delta") this.show(text(line.text) ?? "");
    else if (line.type === "text_end") {
      this.cut ||= line.truncated === true;
      if (this.shown !== "" && !this.shown.endsWith("\n")) this.show("\n");
      if (line.mismatch === true && text(line.notice) !== null) this.out.error(text(line.notice)!);
    } else if (line.type === "update") this.update(line);
    else if (line.type === "error" && text(line.message) !== null) this.refusal = text(line.message);
    else if (line.type === "error") this.problem = PROBLEMS[text(line.code) ?? ""] ?? text(line.summary);
    else if (line.type === "result") {
      const why: unknown = Array.isArray(line.diagnostics) ? line.diagnostics.at(-1) : undefined, unknown = unknownAiWords(why);
      this.last = line;
      this.problem = programAwayWords(why) ?? (unknown === null ? this.problem : `${unknown} amc models list shows the others. Choose one with --ai.`);
    }
  }

  private show(words: string): void {
    if (!this.out.live) return;
    this.shown += words;
    this.out.write(escapeTerminalControls(words));
  }

  private update({ update }: RunLine): void {
    if (update?.sessionUpdate === "tool_call") { this.parts = []; this.shown = ""; this.cut = false; }
    const content = update?.content;
    if (Array.isArray(content)) this.playedThrough ||= content.some(part => text(part?.content?.text)?.includes(PLAYED_THROUGH));
    else if (update?.sessionUpdate === "agent_message_chunk") this.parts.push(text((content as { text?: unknown } | undefined)?.text) ?? "");
  }

  result(exitCode: number): AskResult {
    return { exitCode, record: this.record, ended: text(this.last?.endings?.at(-1)?.reason), answer: this.parts.join(""), usage: this.last?.usage ?? null };
  }

  /** The recorded answer, unless a person has read it already while it came, and then why it ended early. */
  finish({ exitCode, answer }: AskResult): void {
    if (typeof answer === "string" && answer !== "" && (this.shown === "" || this.cut)) this.out.write(`${this.out.live ? escapeTerminalControls(answer) : answer}${answer.endsWith("\n") ? "" : "\n"}`);
    for (const line of this.notes(exitCode)) this.out.error(line);
  }

  /** What a person has to know beside the answer. The AI may say that it saved something. */
  notes(exitCode: number): string[] {
    const why = exitCode === 1 ? this.problem : null, ended = why !== null && NOTHING_SENT.test(why) ? null : ENDED[exitCode] ?? ENDED[1];
    return [...(this.playedThrough ? [NOTHING_CHANGED] : []), ...(exitCode === 0 ? [] : [[ended, why].filter(Boolean).join(" ")])];
  }
}

export const plainLine = (line: string): string => stripVTControlCharacters(line);
