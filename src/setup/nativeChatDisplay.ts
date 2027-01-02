import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { escapeExceptColour, escapeTerminalControls } from "../utils/terminalEscape.js";
import { LIVE_FRAME } from "../llm/adapter/liveTextPreview.js";
import { LOADS_AFTER_MS } from "../llm/programAway.js";
import { endMarkdown, inline, lastBreak, renderMarkdownLine, wrapLine, type MarkdownState } from "../utils/terminalMarkdown.js";
import { nativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { NO_LARGER_LIMIT } from "../agent/runLimits.js";
import { waitingReason, waitingWords } from "../studio/nativeTaskWaiting.js";
import { stopsInWords } from "./nativeChatScope.js";
import { readStepLine, stepLines, stepNow, thoughtLines, type StepFrame } from "./nativeChatSteps.js";

/**
 * What chat shows of a turn child's stderr. The child (`agent-loop run --json --stream`) prints its progress lines and
 * the provisional live reply there; chat turns them into a spinner and the reply rendered as Markdown while it streams.
 * The reply is framed by lines that start with LIVE_FRAME, a byte model text never carries, so a reply cannot end the
 * region early and pose as AMC. The child's setup lines (write scope, policy, confinement) are dropped: chat says those
 * from its own readiness check. Anything else (errors, warnings, refusals) is passed through with colour kept and every
 * other control character shown, never executed.
 */
export interface ChatContextReading { readonly promptTokens: number | null; readonly windowTokens: number | null }
export interface ChatDisplay {
  /** Feed a chunk of the child's stderr. */
  child(text: string): void;
  /** The child closed: flush what is left. */
  end(): void;
  /** Show the spinner (a terminal that can redraw) with this label until the next output. */
  busy(label: string): void;
  /** Remove the spinner line, if shown, and end a half line, so that something else can stand here. */
  clear(): void;
  /** AMC says something in the middle: what the AI wrote before comes first, and the spinner goes on below. While a question of AMC is open, the text of the AI stays back. */
  aside(write: () => void): void;
  /** Keep new text back while the person types, or answers a question of AMC, or let it out again. `answer`: until AMC has a letter, also between two questions for it. */
  hold(on: boolean, why?: "question" | "answer"): void;
  /** Whether text is kept back. */
  held(): boolean;
  /** Show what is kept back so far, and go on keeping new text back. */
  flush(): void;
  /** Start a new turn: forget the last turn's live text and context reading. */
  beginTurn(): void;
  /** The live reply text streamed in this turn, unrendered. */
  liveText(): string;
  /** The code of the fault that ended this turn, as the child named it, or null. */
  failure(): string | null;
  /** The last context reading the child reported in this turn. */
  context(): ChatContextReading | null;
  /** The steps whose end the person saw in this turn, by the number of their call. */
  steps(): ReadonlySet<string>;
  /** Shows the thinking of the AI from now on, with what it thought for this answer so far, or hides it. Gives back whether it shows. */
  toggleThoughts(): boolean;
  /** How many seconds the AI thought for this answer, when the person has not seen its thoughts; else null. */
  unseenThoughts(): number | null;
  /** The record of the chat that is being answered, once the program named it. Null when the steps of it could not be shown. */
  record(): string | null;
}

const LIVE_HEADER = new RegExp(`^${LIVE_FRAME}Live reply · session \\S+ · provisional`);
const LIVE_END = `\n${LIVE_FRAME}[Live preview `;
const LIVE_CLOSED = new RegExp(`^${LIVE_FRAME}\\[Live preview (ended|truncated)`);
const SETUP = [/^tool writes are scoped to: /, /^action policy: /, /^approval mode [a-z-]+: /, /^Approval mode none \(unset\)\. This run adds no human approval gate\./, /^File tools are limited by /, /^this process is not OS-confined/, /^delegat(es|ion) (have|run|is offered|limited|may|receive|are scoped|stop conditions)\b/, /^run limits: /];
/** A line about the set-up of a run, which the chat says itself at its start. */
/** What `failure()` says when the chat reached a limit that somebody set for it. */
export const RUN_LIMIT = "RUN_LIMIT";
/** What `failure()` says when the program began no answer, because the record of the folder does not check out. */
export const RECORD_BROKEN = "RECORD_BROKEN";
/** What `failure()` says when the chat broke off less than a minute ago: its program may still be at work, so AMC waits (sessionRecovery.ts). */
export const BROKE_OFF_JUST_NOW = "BROKE_OFF_JUST_NOW";
const BROKEN_FIRST = "Session start refused. AMC_EVIDENCE_INTEGRITY: ", BROKEN_STEP = `  Next: ${nativeFailureGuidance("AMC_EVIDENCE_INTEGRITY").nextAction}`;
/** Whether a program says with this text that the record does not check out. Another cause has a step of its own in it. */
export const saysRecordBroken = (text: string): boolean => text.startsWith(BROKEN_FIRST) && text.includes(BROKEN_STEP);
export const isSetupLine = (line: string): boolean => { const text = stripVTControlCharacters(line).trimEnd(); return SETUP.some(pattern => pattern.test(text)); };
/**
 * What the person reads when AMC made a chat shorter by itself, or could not. The other notices of this kind are for a script:
 * a step whose size nobody measured, or a short form that was not needed.
 */
function shorterWords(notice: string): string | null {
  const shortened = /^prompt measured (\d+) of (\d+) declared tokens; 0 tool output\(s\) pruned, 1 summary written$/.exec(notice);
  if (shortened && Number(shortened[1]) > Number(shortened[2])) return "The chat was too long. AMC shortened earlier answers and kept your words for the next question.";
  if (/^prompt measured .*; (?:[1-9]\d* tool output\(s\) pruned|\d+ tool output\(s\) pruned, 1 summary)/.test(notice)) return "AMC made the older part of this chat shorter, so that the AI can go on. Your own messages stay word for word.";
  if (notice.endsWith("; asking once more")) return "This chat was too long for this AI. AMC made the older part shorter and asks again.";
  if (/^\d+ older picture\(s\) left /.test(notice)) return "Older pictures left the memory of the AI, so that the new ones fit.";
  const full = /^prompt measured (\d+) of (\d+) declared tokens; (?:nothing was eligible|0 tool output)/.exec(notice);
  if (full === null) return null;
  const share = Math.round(Number(full[1]) / Number(full[2]) * 100);
  return `${share > 100 ? "This chat is longer than this AI can hold at once, so the AI no longer sees its beginning." : `This chat fills ${share}% of what this AI can hold at once.`
  } AMC could not make it shorter by itself, because your own messages and the last steps stay as they are.${
    notice.endsWith(" (local chat)") ? " If the next question has no room, the AI no longer gets its oldest answers." : ""
  } /compact makes a short form, and /new starts a new chat.`;
}
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const WAITS = "Waiting for the AI";

/** Streams one reply: plain prose word by word (wrapped), Markdown block lines (headings, lists, code) once complete. */
class LiveMarkdown {
  private readonly state: MarkdownState = { inCode: false };
  private pending = "";
  private mode: "undecided" | "prose" | "block" = "undecided";
  private col = 0;
  constructor(private readonly write: (text: string) => void, private readonly width: () => number | null) {}

  feed(text: string): void {
    const parts = text.split("\n");
    parts.forEach((part, at) => {
      this.pending += part;
      if (at < parts.length - 1) this.newline(); else this.progress();
    });
  }

  /** Something else stands behind the words now, so the next ones begin a line. */
  broke(): void { this.col = 0; }

  flush(): void { if (this.pending !== "" || this.col > 0) this.newline(); this.endTable(); }

  private endTable(): void { for (const line of endMarkdown(this.state, this.width())) this.write(`${line}\n`); }

  private limit(): number {
    const width = this.width();
    return width === null || width < 21 ? Number.POSITIVE_INFINITY : Math.min(width, 200) - 1;
  }

  private decide(): void {
    if (this.state.inCode) { this.mode = "block"; return; }
    const text = this.pending;
    if (/^\s*(#{0,6}|[-*+_]{0,3}|\d{0,9}[.)]?|>|`{0,3}|~{0,3})$/.test(text)) return;
    this.mode = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\||([-*_])\s*\2)/.test(text) ? "block" : "prose";
    if (this.mode === "prose") this.endTable();
  }

  private progress(): void {
    if (this.mode === "undecided") this.decide();
    if (this.mode !== "prose") return;
    const cut = lastBreak(this.pending);
    if (cut < 0) return;
    this.words(this.pending.slice(0, cut));
    this.pending = this.pending.slice(cut + 1);
  }

  private words(text: string): void {
    for (const styled of inline(escapeTerminalControls(text)).split(" ")) {
      if (styled === "") continue;
      const length = stripVTControlCharacters(styled).length;
      if (this.col > 0 && this.col + 1 + length > this.limit()) { this.write("\n"); this.col = 0; }
      else if (this.col > 0) { this.write(" "); this.col += 1; }
      this.write(styled);
      this.col += length;
    }
  }

  private newline(): void {
    if (this.mode === "undecided") this.decide();
    if (this.mode === "prose" || (this.mode === "undecided" && this.col > 0)) { this.words(this.pending); this.write("\n"); }
    else for (const line of renderMarkdownLine(this.pending, this.state, this.width())) this.write(`${line}\n`);
    this.pending = ""; this.mode = "undecided"; this.col = 0;
  }
}

export function createChatDisplay(options: {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly columns: () => number | null;
  /** The program said which record it writes. */
  readonly named?: (sessionId: string) => void;
  /** The program on this computer that has to load the AI first, null when a company runs it. */
  readonly loads?: () => string | null;
  /** The AI of this chat may send out helpers when it does not plan. */
  readonly helpers?: () => boolean;
  /** The command that goes on with this chat, with what the person typed and AMC does not keep, such as an address. */
  readonly goOn?: (sessionId: string) => string;
  /** The command that goes on from this chat in a copy without its limits. */
  readonly freshCopy?: (sessionId: string) => string;
  /** A terminal that can redraw one line (not TERM=dumb). */
  readonly spinner: boolean;
}): ChatDisplay {
  let line = "";
  let region: { markdown: LiveMarkdown; tail: string } | null = null;
  let live = "";
  let reading: ChatContextReading | null = null;
  let timer: NodeJS.Timeout | null = null;
  let label = "";
  let started = 0;
  let turn = 0;
  let mid = false; // the last line has words and no end yet
  let kept: string | null = null;
  let keptLabel: string | null = null;
  const holding = new Set<"typing" | "question" | "answer">();
  // Steps that began and did not end yet, each with its words, and the ones that ended.
  const open = new Map<string, string>();
  let failing = false; // the line behind it says what to do, and belongs to it
  let failure: string | null = null;
  let startRefused: string | null = null; // held back until the line behind it says whether the chat has words of its own for it
  let ended = new Set<string>(), record: string | null = null;
  // The thoughts of this answer. Hidden ones wait here, for the person can ask for them while the AI works.
  let showThoughts = false, unseen: readonly string[] = [], thinksSince: number | null = null, thoughtMs = 0, answered = false;
  // It has to stay one line, or the next drawing would leave the first half behind.
  const short = () => {
    const loads = label === WAITS && Date.now() - started > LOADS_AFTER_MS ? options.loads?.() ?? null : null, now = loads === null ? label : `${WAITS}. ${loads} may still be loading it`;
    const room = Math.max(12, (options.columns() ?? 200) - 24); return now.length <= room ? now : `${now.slice(0, room - 1)}…`;
  };
  const draw = () => { options.write(`\r\x1b[K${chalk.cyan(SPINNER[turn++ % SPINNER.length])} ${short()} ${chalk.dim(`· ${Math.floor((Date.now() - started) / 1000)}s · Esc stops`)}`); };
  const clear = () => {
    if (timer === null) return;
    clearInterval(timer); timer = null;
    options.write("\r\x1b[K");
  };
  const out = (text: string) => { clear(); options.write(text); mid = !text.endsWith("\n"); };
  const endLine = () => { clear(); if (mid) { out("\n"); region?.markdown.broke(); } };
  const busy = (next: string) => {
    if (kept !== null) { keptLabel = next; return; }
    if (!options.spinner) return;
    label = next;
    if (timer === null) { started = Date.now(); timer = setInterval(draw, 100); timer.unref(); }
    draw();
  };

  const thoughtDone = () => { if (thinksSince !== null) { thoughtMs += Date.now() - thinksSince; thinksSince = null; } };
  const drawThoughts = (texts: readonly string[]) => {
    endLine();
    for (const text of texts) out(`${chalk.dim(answered ? "  What it thought before these words" : "  Thinking")}\n${thoughtLines(text, options.columns()).join("\n")}\n`);
  };

  const onStep = (step: StepFrame) => {
    if (step.kind === "chat") { record = step.sessionId; options.named?.(record); return; }
    if (step.kind === "thinking") { answered = false; thinksSince ??= Date.now(); started = Date.now(); busy("Thinking"); return; }
    thoughtDone();
    if (step.kind === "thought") {
      if (!showThoughts) { unseen = [...unseen, step.text]; return; }
      const before = timer === null ? null : label;
      drawThoughts([step.text]);
      if (before !== null) busy(before);
      return;
    }
    if (step.kind === "lost") record = null;
    if (step.kind === "begun") { open.set(step.id, stepNow(step)); started = Date.now(); busy(stepNow(step)); return; }
    const lines = stepLines(step, options.columns());
    let before = timer === null ? null : label;
    if (step.kind === "ended") { if (before === open.get(step.id)) before = "Working"; ended.add(step.id); open.delete(step.id); }
    if (lines.length > 0) { endLine(); out(`${lines.join("\n")}\n`); }
    const next = [...open.values()].at(-1) ?? before;
    if (next !== null) busy(next);
  };

  let toldShorter = ""; // several steps of one answer can say the same
  const say = (raw: string) => { clear(); options.writeError(`${wrapLine(escapeExceptColour(raw), options.columns()).join("\n")}\n`); };
  const onLine = (raw: string) => {
    const frame = readStepLine(raw);
    if (frame !== null) { onStep(frame); return; }
    const text = stripVTControlCharacters(raw).trimEnd();
    // The record keeps the words before a step and after it apart, and so does the live text that is held against it.
    if (LIVE_HEADER.test(text)) { clear(); thoughtDone(); answered = true; if (live !== "") live += "\n"; region = { markdown: new LiveMarkdown(out, options.columns), tail: "" }; return; }
    // When the live text broke off, the chat shows the recorded answer after it and says so.
    if (text.trim() === "" || LIVE_CLOSED.test(text)) return;
    if (/^turn \d+ started$/.test(text)) { busy("Working"); return; }
    const step = /^step (\d+\.\d+) → model$/.exec(text.trim());
    if (step) { busy(WAITS); return; }
    // The chat says the reason in its own words when the answer ended.
    const tried = /^ {2}step \S+ attempt (\d+) failed; (not )?retrying(?:.* \((\S+), (\S+)\))?/.exec(text);
    if (tried && options.spinner) { if (tried[2] === undefined) busy(`${waitingWords(waitingReason(tried[4]), tried[3] ?? "the AI")} AMC asks again, try ${Number(tried[1]) + 1}`); return; }
    if (options.spinner && /^ {2}step \S+ waits for \d+ms: many requests/.test(text)) { busy(`${waitingWords("minute", "")} AMC goes on by itself`); return; }
    const fault = /^ {2}native error at turn \d+, step \d+: (\w+)/.exec(text);
    if (fault) { failing = true; failure = fault[1]!; return; }
    if (failing && text.startsWith("  Next: ")) { failing = false; return; }
    if (text.startsWith(BROKEN_FIRST)) { startRefused = raw; return; }
    if (startRefused !== null) {
      const first = startRefused; startRefused = null;
      if (text === BROKEN_STEP) { clear(); failure = RECORD_BROKEN; return; }
      say(first);
    }
    if (failure === RECORD_BROKEN && text.startsWith("  First failure: ")) return;
    const refused = /^(CONFIGURATION_MISMATCH|LIVE_WRITER|SEALED|MISSING|TAMPERED): /.exec(text);
    if (refused) { clear(); failure = refused[1]!; return; }
    if (/^UNRECOVERED: .*: session is not stale /.test(text)) { clear(); failure = BROKE_OFF_JUST_NOW; return; }
    if (text.startsWith("Run limit reached: ") && text.endsWith(NO_LARGER_LIMIT)) {
      clear(); failure = RUN_LIMIT;
      wrapLine(NO_LARGER_LIMIT, options.columns()).forEach(part => { out(`${chalk.yellow(part)}\n`); });
      return;
    }
    const limit = /^Run limit reached: ((?:max-(?:tokens|cost-usd|turns)|timeout-ms):[\d.]+)(?: \((about)[^)]*\))?\. .*larger limit: --session (\S+) (--stop \S+)$/.exec(text);
    if (limit) {
      clear(); failure = RUN_LIMIT;
      const [, stop, about, id, larger] = limit, { chat, answer } = stopsInWords([stop!]);
      wrapLine(`${answer !== null ? `This answer reached ${answer}` : `This chat ${stop!.startsWith("max-turns:") ? "reached" : "went past"} ${chat}`}, the limit that it has.${
        about ? " A request that was stopped or failed counts by an estimate." : ""} To go on with it, type /exit, and then this:`, options.columns()).forEach(part => { out(`${chalk.yellow(part)}\n`); });
      out(`  ${options.goOn?.(id!) ?? `amc chat --session ${id}`} ${larger}\n`); // in one piece, so that it can be copied
      return;
    }
    // Nobody could count, so a larger number does not help. An AI that costs nothing has no price either.
    const uncounted = /^Run limit reached: (max-(?:tokens|cost-usd):[\d.]+) \(.*\)\. .*A larger number does not help\. /.exec(text)?.[1];
    if (uncounted !== undefined) {
      clear(); failure = RUN_LIMIT;
      const command = record === null ? undefined : options.freshCopy?.(record);
      wrapLine(`AMC ${uncounted.startsWith("max-cost-usd:") ? "has no price for one step" : "does not know what one step used"}, so it cannot keep the limit of ${stopsInWords([uncounted]).chat}.${
        command === undefined ? "" : " To go on in a copy without the limits of this chat, type /exit, and then this:"}`, options.columns()).forEach(part => { out(`${chalk.yellow(part)}\n`); });
      if (command !== undefined) out(`  ${command}\n`);
      return;
    }
    const notice = /^ {2}step \S+ automatic compaction: (.+)$/.exec(text);
    if (notice) {
      const words = shorterWords(notice[1]!);
      if (words !== null && words !== toldShorter) { endLine(); toldShorter = words; wrapLine(words, options.columns()).forEach(part => { out(`${chalk.dim(part)}\n`); }); }
      return;
    }
    const context = /^step \d+\.\d+ context: prompt (\d+|unmeasured) tokens(?: of (\d+))?/.exec(text.trim());
    if (context) { reading = { promptTokens: context[1] === "unmeasured" ? null : Number(context[1]), windowTokens: context[2] === undefined ? null : Number(context[2]) }; return; }
    if (/^turn \d+ ended: (complete|error|blocked|cancelled)$/.test(text)) { clear(); return; }
    if (isSetupLine(text)) return;
    if (text.startsWith("plan mode: only ")) { clear(); wrapLine(`Plan first: the AI only reads for this answer${options.helpers?.() === true ? ", and it sends out no helpers" : ""}. /mode usual lets it work again.`, options.columns()).forEach(part => { out(`${chalk.dim(part)}\n`); }); return; }
    say(raw);
  };

  const outside = (text: string) => {
    const parts = (line + text).split("\n");
    line = parts.pop()!;
    for (let at = 0; at < parts.length; at++) {
      onLine(parts[at]!);
      // A header opens the live region: the rest of this chunk is reply text.
      if (region !== null) { const rest = [...parts.slice(at + 1), line].join("\n"); line = ""; inside(rest); return; }
    }
  };
  const inside = (text: string) => {
    const current = region!;
    const buffer = current.tail + text;
    const end = buffer.indexOf(LIVE_END);
    if (end >= 0) {
      const reply = buffer.slice(0, end);
      live += reply; current.markdown.feed(reply); current.markdown.flush();
      region = null;
      outside(buffer.slice(end + 1));
      return;
    }
    // Hold back a tail that could be the start of the end marker.
    let keep = 0;
    for (let n = Math.min(LIVE_END.length - 1, buffer.length); n > 0; n--) if (LIVE_END.startsWith(buffer.slice(-n))) { keep = n; break; }
    const reply = buffer.slice(0, buffer.length - keep);
    current.tail = buffer.slice(buffer.length - keep);
    live += reply; current.markdown.feed(reply);
  };

  const child = (text: string) => { if (kept !== null) kept += text; else if (region === null) outside(text); else inside(text); };
  const hold = (on: boolean, why: "typing" | "question" | "answer" = "typing") => {
    if (on) holding.add(why); else holding.delete(why);
    keep(holding.size > 0);
  };
  const keep = (on: boolean) => {
    if (on) {
      if (kept !== null) return;
      if (timer !== null) keptLabel = label;
      endLine(); kept = "";
      return;
    }
    const text = kept, next = keptLabel;
    kept = null; keptLabel = null;
    if (next !== null) busy(next);
    if (text) child(text);
  };
  const flush = () => { if (kept !== null) { keep(false); keep(true); } };
  return {
    child, hold, flush,
    held: () => kept !== null && kept !== "",
    aside: write => {
      if (!holding.has("question") && !holding.has("answer")) flush();
      const turning = timer !== null, since = started;
      endLine();
      write();
      if (turning) { busy(label); started = since; }
    },
    end: () => {
      const typing = kept !== null;
      keep(false);
      if (region !== null) { const current = region; region = null; live += current.tail; current.markdown.feed(current.tail); current.markdown.flush(); }
      if (line !== "") { const rest = line; line = ""; onLine(rest); }
      if (startRefused !== null) { say(startRefused); startRefused = null; }
      endLine();
      keptLabel = null;
      if (typing) kept = "";
    },
    busy, clear: endLine,
    toggleThoughts: () => {
      showThoughts = !showThoughts;
      if (showThoughts && unseen.length > 0) { const texts = unseen; unseen = []; drawThoughts(texts); }
      return showThoughts;
    },
    unseenThoughts: () => unseen.length === 0 ? null : Math.max(1, Math.round(thoughtMs / 1000)),
    beginTurn: () => { toldShorter = ""; unseen = []; thinksSince = null; thoughtMs = 0; answered = false; live = ""; reading = null; record = null; failure = null; failing = false; ended = new Set(); open.clear(); },
    liveText: () => live,
    failure: () => failure,
    context: () => reading,
    steps: () => ended,
    record: () => record
  };
}
