import chalk from "chalk";
import { z } from "zod";
import { nativeValidationCheckResultSchema } from "../agent/nativeValidationResult.js";
import { VERIFICATION_CHANGED_KIND } from "../agent/verifyWatch.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { mcpResultWords, mcpToolWords } from "../mcp/mcpToolWords.js";
import { readApprovalAnswerMeta } from "../session/approvalEventMeta.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
import { thinkingRows, thoughtsOf } from "../studio/chatReads.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { LIVE_FRAME } from "../llm/adapter/liveTextPreview.js";
import { ranByRule } from "../tools/guards/actionPolicyGuard.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { wrapLine } from "../utils/terminalMarkdown.js";
import type { EvidenceEvent } from "../types.js";
import { callArguments, callTarget, commandEnds, readText, simulatedCall, simulatedReason } from "./nativeInteractiveResults.js";
import { refusedWords } from "./refusedWords.js";

/**
 * The steps of the AI, as the terminal chat shows them. The program that answers reads each step from the signed record and
 * sends it as one line that begins with LIVE_STEP (src/cli-agent-live-steps.ts); the chat draws it. `/show` reads the same
 * steps from the record later. Names, paths and outputs are text from outside: they are escaped where they are drawn.
 */
export const LIVE_STEP = `${LIVE_FRAME}step `;
/** Lines of a change that stand under its step. The rest opens with /show. */
const SHOWN_LINES = 20;
const MAX_LINE = 400;
/** Letters of a command that /show writes. */
const WHOLE_TARGET = 20_000;

type Ending = "done" | "failed" | "refused" | "refused-by-person" | "simulated" | "stopped" | "never-began" | "unknown";
export interface EndedStep {
  readonly kind: "ended";
  readonly id: string;
  readonly tool: string;
  readonly target: string;
  /** The number for /show. */
  readonly at: number;
  readonly ending: Ending;
  /** The reason of a refusal, or the first words of an output. */
  readonly said: string;
  /** `said` is no line of the output, but what the end of the command means, or why AMC did not let the step run. */
  readonly meant?: true;
  /** The signed rule that let it run without a question. */
  readonly rule?: string;
  readonly lines: readonly string[];
  /** All lines, also those that are not in `lines`. */
  readonly all: number;
}
export type StepFrame =
  /** The record that these steps belong to. */
  | { readonly kind: "chat"; readonly sessionId: string }
  | { readonly kind: "begun"; readonly id: string; readonly tool: string; readonly target: string }
  | EndedStep
  | { readonly kind: "list"; readonly name: "todo" | "plan"; readonly items: readonly { readonly text: string; readonly status: string }[] }
  /** The AI thinks. */
  | { readonly kind: "thinking" }
  /** What it thought, once that is recorded. */
  | { readonly kind: "thought"; readonly text: string }
  /** AMC cannot check the record any more, so no further step is shown. */
  | { readonly kind: "lost" };

/** A tool in words: while it works, afterwards, and what did not happen. */
const WORDS: Readonly<Record<string, readonly [string, string, string]>> = {
  "fs.read": ["Reads", "Read", "read"], folder_read: ["Reads in another folder:", "Read in another folder:", "read in another folder:"], ls: ["Looks into", "Looked into", "look into"], glob: ["Looks for", "Looked for", "look for"],
  grep: ["Searches for", "Searched for", "search for"], "fs.write": ["Writes", "Wrote", "write"], "fs.edit": ["Changes", "Changed", "change"],
  apply_patch: ["Changes files", "Changed files", "change files"], bash: ["Runs", "Ran", "run"], job_start: ["Starts", "Started", "start"],
  web_fetch: ["Opens", "Opened", "open"], web_search: ["Searches the web for", "Searched the web for", "search the web for"],
  todo: ["Writes its to-do list", "Wrote its to-do list", "write its to-do list"], plan: ["Writes its plan", "Wrote its plan", "write its plan"],
  plan_exit: ["Shows you its plan", "Showed you its plan", "show you its plan"],
  delegate: ["Asks a helper:", "Asked a helper:", "ask a helper:"], ask_user: ["Asks you", "Asked you", "ask you"],
  amc_look: ["Looks at what AMC knows", "Looked at what AMC knows", "look at what AMC knows"],
  "skill.load": ["Loads the skill", "Loaded the skill", "load the skill"], check: ["Checks with", "Checked with", "check with"]
};
/** Tools whose words are the lines of a file, so they get colours. */
export const CHANGES: ReadonlySet<string> = new Set(["fs.write", "fs.edit", "apply_patch"]);
/** Tools whose first line says little: how many lines there were is enough. */
const READS = new Set(["fs.read", "folder_read", "ls", "glob", "grep"]);

const phrase = (tool: string, target: string, when: 0 | 1 | 2): string => {
  const words = Object.hasOwn(WORDS, tool) ? WORDS[tool]![when] : `${(["Uses", "Used", "use"] as const)[when]} ${tool}`;
  return escapeTerminalControls(target === "" ? words : `${words} ${target}`);
};
const cut = (line: string, max: number): string => line.length <= max ? line : `${line.slice(0, Math.max(1, max - 1))}…`;
const hidden = (text: string): string => redactSecrets(text, type => `[REDACTED:${type}]`).redacted;

/** A line of a change in colours: what goes red, what comes green. The signs stay, so it reads without colours too. A screen reader gets words for them. */
export function colourChange(line: string): string {
  if (/^(--- (a\/|\/dev\/null)|\+\+\+ (b\/|\/dev\/null))/.test(line)) return chalk.bold(line);
  if (process.env.SCREEN_READER && /^[-+]/.test(line)) return `${line.startsWith("+") ? "added" : "removed"}: ${line.slice(1)}`;
  return line.startsWith("+") ? chalk.green(line) : line.startsWith("-") ? chalk.red(line) : line.startsWith("@@") ? chalk.dim(line) : line;
}

const meta = (event: EvidenceEvent): Record<string, unknown> => {
  try { return JSON.parse(event.meta_json) as Record<string, unknown>; } catch { return {}; }
};

/** The lines of a result for a person. A change shows only the change; of a new file, its words. */
function linesOf(tool: string, text: string, call: Record<string, unknown>): string[] {
  const words = mcpResultWords(text);
  // AMC marks for the AI where the words of a helper begin and end. A person reads the words.
  let body = words ?? (tool === "delegate" ? text.replace(/^\[amc: reply of delegate [^\n]*\n/m, "").replace(/\n\[amc: end of reply of delegate [^\n]*$/, "") : text);
  if (words === null) try { const parsed: unknown = JSON.parse(text); body = typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2); } catch { /* plain text */ }
  if (CHANGES.has(tool)) {
    const change = body.search(/^--- a\//m);
    if (change >= 0) body = tool === "apply_patch" ? body.slice(change) : body.slice(change).replace(/^--- a\/.*\n\+\+\+ b\/.*\n/, "");
    // Behind the change AMC tells the AI things about older reads. A line of a change begins with one of these signs.
    if (change >= 0) body = body.split("\n").filter(line => /^[-+ @\\]/.test(line)).join("\n");
    else if (body.startsWith("created ") && typeof call.content === "string") body = call.content.replace(/\n$/, "").replace(/^/gm, "+");
  }
  return hidden(body).replace(/\s+$/, "").split("\n").filter((line, at, all) => line !== "" || all.length > 1);
}

/** Reads steps from checked rows, one row after the other. */
export function createStepReader(workspace: string) {
  const calls = new Map<string, { readonly tool: string; readonly at: number; readonly event: EvidenceEvent }>();
  const asked = new Map<string, string>(), no = new Set<string>(), open = new Set<string>(), waits = new Set<string>(), tried = new Set<string>(), ends = commandEnds(workspace);
  let count = 0;
  return {
    /** A person said no to this call. */
    saidNo: (id: string): boolean => no.has(id),
    /** What this row says about a step, or null. `whole` keeps every line. */
    read(event: EvidenceEvent, whole = false): Exclude<StepFrame, { kind: "chat" | "list" | "lost" | "thinking" }> | null {
      const row = meta(event), id = row.toolCallId, end = ends(event);
      if (event.event_type === "turn/start") { count = 0; calls.clear(); }
      if (event.event_type === "approval/request" && typeof row.approvalId === "string" && typeof id === "string") { asked.set(row.approvalId, id); waits.add(id); }
      if (event.event_type === "approval/answer") {
        const answer = readApprovalAnswerMeta(event.meta_json), call = answer === null ? undefined : asked.get(answer.approvalId);
        if (call !== undefined && answer?.answer === "deny") no.add(call);
        if (call !== undefined && answer?.answer === "allow") waits.delete(call);
        // The person stopped, or the time ran out.
        if (call !== undefined && answer?.answer === "unavailable" && answer.approvalRequestId !== null) open.add(call);
      }
      if (event.event_type === "audit") { const call = simulatedCall(row); if (call !== null) tried.add(call); }
      if (event.event_type === "assistant/block" && row.blockKind === "thinking") {
        const text = thoughtsOf(workspace, [event]).text.trim();
        return text === "" ? null : { kind: "thought", text };
      }
      if (typeof id !== "string") return null;
      if (event.event_type === "tool/call") {
        const name = typeof row.toolName === "string" ? row.toolName : "tool", tool = mcpToolWords(workspace, name) ?? name;
        calls.set(id, { tool, at: count += 1, event });
        return { kind: "begun", id, tool, target: callTarget(workspace, event) };
      }
      if (event.event_type !== "tool/result") return null;
      const call = calls.get(id), tool = call?.tool ?? "tool", read = readText(workspace, event), text = "text" in read ? read.text : "";
      const simulated = row.outcome === "OK" && tried.has(id);
      const ending: Ending = simulated ? "simulated" : row.outcome === "OK" ? "done" : row.outcome === "DENIED" ? no.has(id) ? "refused-by-person" : "refused"
        : end?.fine === true ? "done" : row.outcome === "ERROR" ? "failed" : row.outcome === "CANCELLED" ? waits.has(id) ? "never-began" : "stopped" : "unknown";
      const byRule = ranByRule(text), lines = "problem" in read ? [] : linesOf(tool, byRule?.output ?? text, callArguments(workspace, call?.event));
      const spilled = extractSpillRef(event.meta_json) !== null, exit = Number.isSafeInteger(row.exitCode) && row.exitCode !== 0 ? `exit ${String(row.exitCode)}: ` : "";
      const why = ending === "refused" && !open.has(id) ? refusedWords(hidden(text), workspace) : null;
      const said = "problem" in read ? read.problem : why !== null ? cut(why, 2000) : (ending === "refused" && open.has(id) ? "nobody said yes" : ending === "refused" ? hidden(text.replace(/^\[amc\] /, "")).replace(/\s+/g, " ").slice(0, 2000)
        : simulated ? cut(simulatedReason(text), 240)
        : end !== null ? end.fine ? end.words : `exit ${String(row.exitCode)}, and ${end.words}`
        : ending === "done" && (CHANGES.has(tool) || READS.has(tool)) ? "" : `${row.timedOut === true ? "timed out: " : exit}${cut(lines.find(line => line.trim() !== "")?.trim() ?? "", 100)}`);
      return { kind: "ended", id, tool, target: call === undefined ? "" : callTarget(workspace, call.event, whole ? WHOLE_TARGET : undefined), at: call?.at ?? 0, ending, said,
        lines: whole ? [...lines, ...(spilled ? ["AMC kept only this part of a long output here."] : [])]
          : CHANGES.has(tool) && (ending === "done" || ending === "simulated") ? lines.slice(0, SHOWN_LINES).map(line => cut(line, MAX_LINE)) : [],
        all: end === null ? lines.length : lines.filter(line => line.trim() !== "" && !/^\[?amc[\]:] /.test(line)).length, ...((end ?? why) !== null && { meant: true as const }), ...(byRule !== null && { rule: byRule.rule }) };
    }
  };
}

/** The line of a step from the program that answers, or null for any other line. */
export function readStepLine(raw: string): StepFrame | null {
  if (!raw.startsWith(LIVE_STEP)) return null;
  try {
    const frame = JSON.parse(raw.slice(LIVE_STEP.length)) as StepFrame;
    return typeof frame === "object" && frame !== null && typeof frame.kind === "string" ? frame : null;
  } catch { return null; }
}

/** What the turning line says while a step works. */
export const stepNow = (step: { readonly tool: string; readonly target: string }): string => phrase(step.tool, step.target, 0);

const SIGNS: Readonly<Record<Ending, () => string>> = { done: () => chalk.green("✓"), failed: () => chalk.red("✗"), refused: () => chalk.red("✗"), "refused-by-person": () => chalk.red("✗"),
  simulated: () => chalk.yellow("○"), stopped: () => chalk.yellow("○"), "never-began": () => chalk.red("✗"), unknown: () => chalk.yellow("?") };

function headOf(step: EndedStep): string {
  const did = phrase(step.tool, step.target, 1), not = `Did not ${phrase(step.tool, step.target, 2)}`, said = escapeTerminalControls(step.said);
  const words = step.ending === "done" ? `${did}${said === "" ? "" : ` · ${said}`}` : step.ending === "failed" ? `${did} · failed${said === "" ? "" : `: ${said}`}`
    : step.ending === "refused-by-person" ? `${not} · you said no` : step.ending === "refused" ? step.meant ? `${not}. ${said}` : `${not} · refused${said === "" ? "" : `: ${said}`}`
      : step.ending === "simulated" ? `${not} · only simulated${said === "" ? "" : `: ${said}`}` : step.ending === "never-began" ? `${not} · stopped` : step.ending === "stopped" ? `${did} · stopped` : `${did} · AMC does not know how it ended${said === "" ? "" : `: ${said}`}`;
  return `  ${SIGNS[step.ending]()} ${words}${step.rule === undefined ? "" : chalk.dim(` · by the rule: ${escapeTerminalControls(step.rule)}`)}`;
}

/** What the AI thought, set apart from what it says. */
export const thoughtLines = (text: string, columns: number | null): string[] =>
  text.split("\n").flatMap(line => wrapLine(escapeTerminalControls(line.replace(/\t/g, "  ")), columns === null ? null : Math.max(columns - 4, 21))).map(line => chalk.dim(`  │ ${line}`.trimEnd()));

/** What the AI thought before its last answer in this chat, read from the checked record. Empty when nothing is kept. */
export function lastThoughts(workspace: string, sessionId: string): string {
  const answer = [...thinkingRows(loadSessionEventHistory({ workspace, sessionId }).events).values()].at(-1) ?? [];
  return answer.length === 0 ? "" : thoughtsOf(workspace, answer).text.trim();
}

/** A step for the screen, or the to-do list, or the sentence that ends the view. */
export function stepLines(step: StepFrame, columns: number | null): string[] {
  if (step.kind === "chat" || step.kind === "begun" || step.kind === "thinking") return [];
  if (step.kind === "thought") return thoughtLines(step.text, columns);
  if (step.kind === "lost") return ["AMC could not check the record while it was written, so it shows no steps. The answer is checked at its end, as always."];
  if (step.kind === "list") {
    const done = step.items.filter(one => one.status === "completed" || one.status === "done").length, title = step.name === "todo" ? "To do" : "Plan";
    if (step.items.length === 0) return [];
    if (done === step.items.length) return [`  ${chalk.bold(title)} ${chalk.dim(`· all ${done} done`)}`];
    const open = step.items.filter(one => one.status !== "completed" && one.status !== "done");
    return [`  ${chalk.bold(title)}${done === 0 ? "" : chalk.dim(` · ${done} done`)}`,
      ...open.map(one => `    ${one.status === "in_progress" ? chalk.cyan("▸") : one.status === "blocked" ? chalk.red("✗") : "○"} ${escapeTerminalControls(one.text.replace(/\s+/g, " "))}`)];
  }
  // The list, or the plan with its question, comes right after it.
  if (step.ending === "done" && ["todo", "plan", "plan_exit"].includes(step.tool)) return [];
  const width = columns === null || columns < 21 ? MAX_LINE : columns - 5, more = step.all - step.lines.length;
  const seen = step.lines.length > 0 || step.said === "" || step.meant ? 0 : 1;
  const rest = more - seen <= 0 || step.ending === "refused" || step.ending === "refused-by-person" || step.ending === "simulated" ? ""
    : `${more - seen}${step.lines.length + seen > 0 ? " more" : ""} line${more - seen === 1 ? "" : "s"}: /show ${step.at}`;
  return [...wrapLine(`${headOf(step)}${rest !== "" && step.lines.length === 0 ? chalk.dim(` · ${rest}`) : ""}`, columns, "    "),
    ...step.lines.map(line => `    ${colourChange(cut(escapeTerminalControls(line.replace(/\t/g, "  ")), width))}`),
    ...(rest !== "" && step.lines.length > 0 ? [`    ${chalk.dim(rest)}`] : [])];
}

/** The end of the checks of the folder: one row that names each of them. In a goal they run after each round. */
const checksEnd = (event: EvidenceEvent): boolean => { const row = event.event_type === "audit" ? meta(event) : {}; return (row.kind === "native-validation" || row.kind === "native-goal-check") && row.phase === "finished"; };
/** Why a check did not run to its end, in words. */
const NOT_CHECKED: Readonly<Record<string, readonly [Ending, string]>> = {
  "execution-denied": ["refused", "a rule or a person did not allow it"], "earlier-layer-failed": ["refused", "a check before it failed"], "day-limit": ["refused", "the limit of this folder for today is reached"],
  "deadline-exceeded": ["failed", "it took too long"], cancelled: ["stopped", ""]
};
/** The checks of the folder as AMC ran them last in this answer. They come after the steps of the AI, whatever it did in between. */
function checkSteps(workspace: string, rows: readonly EvidenceEvent[], steps: number, saidNo: (id: string) => boolean): EndedStep[] {
  const ended = rows.filter(checksEnd).at(-1), checks = z.array(nativeValidationCheckResultSchema).safeParse(ended === undefined ? [] : meta(ended).checks);
  return (checks.data ?? []).map((check, index) => {
    const row = rows.find(event => event.id === check.outputEventId), read = row === undefined ? { text: "" } : readText(workspace, row), lines = "problem" in read ? [] : linesOf("bash", read.text, {}).filter(line => line !== "");
    const [ending, said] = check.status === "passed" ? ["done", ""] as const : check.status === "failed" ? ["failed", `exit ${check.exitCode}`] as const
      : check.callId !== null && saidNo(check.callId) ? ["refused-by-person", ""] as const : NOT_CHECKED[check.reason ?? ""] ?? ["unknown", ""] as const;
    return { kind: "ended", id: check.id, tool: "check", target: check.title, at: steps + index + 1, ending, said: "problem" in read ? read.problem : said, ...(ending.startsWith("refused") ? { lines: [], all: 0 } : { lines, all: lines.length }) };
  });
}

/** What the checks of the folder said that failed when they ran last in this record. A long output says most at its end. Empty when none failed. */
export function failedChecks(workspace: string, sessionId: string): string[] {
  const rows = loadSessionEventHistory({ workspace, sessionId }).events.map(event => evidenceWithOpenedMetadata(workspace, event));
  return checkSteps(workspace, rows, 0, () => false).filter(({ ending }) => ending === "failed").flatMap(step => {
    const end = step.lines.slice(-SHOWN_LINES), short = end.length < step.lines.length;
    return [headOf({ ...step, said: end.length === 0 ? step.said : "" }), ...(short ? [`    Its last ${SHOWN_LINES} lines:`] : []), ...end.map(line => `    ${escapeTerminalControls(line)}`)];
  });
}

const watchedFiles = z.object({ paths: z.array(z.string()), more: z.number().int().nonnegative() });
/** One sentence for the person when files that they asked AMC to watch changed in this record, for example tests. */
export function watchedChange(workspace: string, sessionId: string): string | null {
  const rows = loadSessionEventHistory({ workspace, sessionId }).events.map(event => evidenceWithOpenedMetadata(workspace, event))
    .filter(event => event.event_type === "audit" && meta(event).kind === VERIFICATION_CHANGED_KIND);
  if (rows.length === 0) return null;
  const files = new Set<string>();
  let incomplete = false;
  for (const row of rows) {
    const read = readText(workspace, row);
    let listed: z.infer<typeof watchedFiles> | null = null;
    try { listed = watchedFiles.parse(JSON.parse("text" in read ? read.text : "")); } catch { /* The names are not in the record any more. The sentence stands without them. */ }
    listed?.paths.forEach(path => files.add(path));
    if (!listed || listed.more > 0) incomplete = true;
  }
  const named = [...files].slice(0, 5).map(path => path.replaceAll("\n", "\\n").replaceAll("\t", "\\t"));
  const rest = files.size - named.length;
  const others = incomplete ? " and others" : rest > 0 ? ` and ${rest} more` : "";
  return escapeTerminalControls(`Files that you asked AMC to watch changed during the goal${named.length === 0 ? "" : `: ${named.join(", ")}${others}`}. Read them before you rely on the checks.`);
}

/** `/show`: one step of the last answer that had steps, the last one, or all of them, whole, read again from the checked record. A check of the folder that failed is what /show opens first. `most`: only so many lines of each step (the key for the steps). */
export const openSteps = (workspace: string, sessionId: string, which: number | "last" | "all", most?: number): string[] => stepsOf(workspace, sessionId, which, most).lines;

/** `turn`: the answer that these steps belong to. */
function stepsOf(workspace: string, sessionId: string, which: number | "last" | "all", most?: number): { readonly turn?: number | null | undefined; readonly lines: string[] } {
  const reader = createStepReader(workspace), events = loadSessionEventHistory({ workspace, sessionId }).events.map(event => evidenceWithOpenedMetadata(workspace, event));
  const turnOf = (event: EvidenceEvent) => extractEnvelope(event.meta_json)?.turn, turns = events.filter(event => event.event_type === "turn/start").map(turnOf);
  // The screen names /show 4 behind a step, and an answer without steps can stand below it by now.
  const from = [...events].reverse().find(event => (event.event_type === "tool/result" || checksEnd(event)) && turns.includes(turnOf(event))), last = from === undefined ? undefined : turnOf(from);
  const rows = events.filter(event => last !== undefined && turnOf(event) === last), done = rows.flatMap(event => { const step = reader.read(event, true); return step?.kind === "ended" ? [step] : []; });
  const checks = checkSteps(workspace, rows, Math.max(0, ...done.map(step => step.at)), reader.saidNo), steps = [...done, ...checks];
  if (steps.length === 0) return { lines: ["No answer of this chat had steps yet."] };
  const answer = last === turns.at(-1) ? "The last answer" : "That answer";
  const wanted = which === "all" ? steps : which === "last" ? [checks.find(check => check.ending === "failed") ?? steps.at(-1)!] : steps.filter(step => step.at === which);
  if (wanted.length === 0) return { lines: [`${answer} had ${steps.length} step${steps.length === 1 ? "" : "s"}. Type a number from 1 to ${steps.length}.`] };
  const squashed = (lines: readonly string[]) => lines.join(" ").replace(/\s+/g, " ");
  // A check without a word has its reason in its line.
  const more = (step: EndedStep) => step.tool === "check" ? step.lines.length === 0 : (step.ending === "refused" || step.ending === "simulated") && !squashed(step.lines).includes(step.said);
  const title = last === turns.at(-1) ? "Steps of the last answer:" : "The last answer has no steps. An earlier one has these:";
  return { turn: last, lines: [...(most === undefined ? [] : [title]), ...wanted.flatMap(step => [`${step.at}. ${headOf({ ...step, said: more(step) ? step.said : "" }).trimStart()}`,
    ...(most === undefined ? step.lines : step.lines.slice(0, most).map(line => cut(line, MAX_LINE))).map(line => `    ${CHANGES.has(step.tool) ? colourChange(escapeTerminalControls(line)) : escapeTerminalControls(line)}`),
    ...(most === undefined || step.lines.length <= most ? [] : [`    ${chalk.dim(`${step.lines.length - most} more line${step.lines.length - most === 1 ? "" : "s"}: /show ${step.at}`)}`])])] };
}

export const NO_ANSWER = "There is no answer yet. Ask something first.";
/** What the key for the steps shows, also while the AI writes. Pressed again for the same answer it shows what is new since. */
export function createStepsKey(): (workspace: string, sessionId: string | null) => readonly string[] {
  let before: readonly string[] = [], answer = "";
  return (workspace, sessionId) => {
    if (sessionId === null) return [NO_ANSWER];
    try {
      const { turn, lines } = stepsOf(workspace, sessionId, "all", 20), again = turn !== undefined && answer === `${sessionId} ${turn}`;
      const from = again ? lines.findIndex((line, at) => line !== before[at]) : 0;
      [before, answer] = [lines, `${sessionId} ${turn}`];
      return from === -1 ? ["The steps stand above. /show all writes them again."] : lines.slice(from);
    } catch { return ["AMC could not check the record of this chat, so it shows no steps."]; }
  };
}
