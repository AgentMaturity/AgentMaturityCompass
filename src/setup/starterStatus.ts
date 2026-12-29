/** /status and the end of a terminal chat for a person who wants the short form. Pro and `/status all` have every line (nativeChatSummary.ts). */
import type { ToolsetReadiness } from "../agent/agentToolset.js";
import { resolveAgentId } from "../fleet/paths.js";
import { field } from "../llm/programAway.js";
import { listChats } from "../session/chatRows.js";
import { resolveLatestSession } from "../session/latestSession.js";
import { monthLine } from "../studio/personMonth.js";
import { chatRuleNotice } from "../rules/workingNotice.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import type { ChatContextReading } from "./nativeChatDisplay.js";
import type { ChatSettings } from "./nativeChatInput.js";
import { chatLimitLines } from "./nativeChatScope.js";
import type { NativeChatChildSummary } from "./nativeChatResult.js";
import { whyNoAnswer } from "./nativeChatFailure.js";
import { usageInWords } from "./nativeChatSummary.js";
import { renderNativeGuideCommand } from "./nativeFirstUseGuide.js";
import { aiInWords, costsNothing, inCopyWords, whoGetsWords, whoSaysYes, type ChatFacts } from "./starterWords.js";

const inTry = <T>(work: () => T, otherwise: T): T => { try { return work(); } catch { return otherwise; } };

/** Starting over cannot help when even the first request was too large. A copy begins at turn 1 too, but there the old answers fill it. */
export function stoppedAnswer(summary: NativeChatChildSummary, turn: number | undefined, ended: string | null, copy: boolean): string | null {
  if (turn === 1 && !copy && Array.isArray(summary.diagnostics)) {
    const last = (summary.diagnostics as unknown[]).filter(row => field(row, "turn") === turn).at(-1);
    const code = field(field(last, "guidance"), "code");
    if (field(last, "step") === 1 && code === "CONTEXT_WINDOW_EXCEEDED" && (ended === null || ended === code)) {
      return "This AI holds too little for AMC's own words and your first question together. Raise ai.memory-size or choose another AI with /model.";
    }
  }
  return whyNoAnswer(summary, turn, ended);
}

/** The two commands to go on and to check, as short as they can be for this chat. `flags`: what the person typed and AMC does not keep. */
export function shortCommands(workspace: string, agentId: string, sessionId: string, flags: readonly string[]): { readonly resume: string; readonly check: string } {
  const agent = agentId === inTry(() => resolveAgentId(workspace), null) ? [] : ["--agent", agentId];
  const latest = inTry(() => resolveLatestSession({ workspace, agentId, brokenOff: true }), null);
  const goesOn = latest?.ok === true && latest.session.sessionId === sessionId && latest.newerInBrowser === undefined && latest.newerOpen === undefined;
  const newest = inTry(() => listChats(workspace, agentId).rows.find(row => row.sessionId !== null)?.sessionId, null) === sessionId;
  const line = (...argv: readonly string[]): string => renderNativeGuideCommand({ cwd: workspace, argv: ["amc", ...argv] });
  return { resume: line("chat", ...agent, ...flags, ...(goesOn ? ["--continue"] : ["--session", sessionId])), check: line("session", "check", ...(newest ? [] : [sessionId]), ...agent) };
}

/** Switches that the next start works out in the same way as this one, when the person did not type them. */
const WORKED_OUT = new Set(["--agent", "--credentials-file", "--base-url", "--credential", "--approval-mode", "--no-delegate"]);

/**
 * Whether a short command begins the same chat again: each switch of this start stands in the command, is kept with the chat with
 * the same value, or is worked out in the same way. A switch that this function does not know needs the long command.
 */
export function comesBackByItself(argv: readonly string[], typed: readonly string[], saved: ChatSettings | null): boolean {
  if (saved === null) return false;
  const kept = saved as Readonly<Record<string, string | false | undefined>>, inCommand = new Set(typed);
  return argv.every((word, at) => {
    if (!word.startsWith("--")) return true;
    if (inCommand.has(word) || WORKED_OUT.has(word)) return true;
    const off = word.startsWith("--no-"), key = word.slice(off ? 5 : 2).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), value = argv[at + 1];
    if (off) return kept[key] === false;
    if (key === "stop") return typeof kept.stop === "string" && value !== undefined && kept.stop.split(" ").includes(value);
    return kept[key] === value && value !== undefined || (key === "model" && kept.provider === "stub");
  });
}

function filled({ facts, summary, context: reading }: ShortStatus): string {
  if (facts.sessionId === null && facts.forkFrom === null) return "nothing is in it yet.";
  // The terminal keeps its last reading across /new, /resume and /fork.
  if (facts.forkFrom !== null || summary?.sessionId !== facts.sessionId || reading === null || reading.promptTokens === null)
    return "AMC knows after the next answer how full it is.";
  if (reading.windowTokens === null || reading.windowTokens <= 0) return "AMC does not know how much this AI reads at once. Set the size with ai.memory-size.";
  const full = Math.round(reading.promptTokens / reading.windowTokens * 100);
  return `about ${full}% of what this AI reads at once.${full >= 60 ? " /compact makes the chat shorter." : ""}`;
}

/** Where the tools of the AI may write, and whether it can run commands. Null without tools for the folder. */
function limits(toolset: ToolsetReadiness | null, earlier: boolean): string | null {
  if (toolset === null) return null;
  const where = toolset.writeScope.length === 0 ? "It may change no file" : toolset.writeScope.some(path => ["**", "./**", "**/*", "./**/*"].includes(path)) ? "It may change files in this folder" : `It may change files only in ${toolset.writeScope.join(", ")}`;
  const commands = !toolset.shell.offered ? "It cannot run commands here." : !toolset.commandsOn ? "Commands are off in this folder." : toolset.shell.boundary === null ? "Commands run outside the fence, with all your rights." : "Commands run inside a fence of your computer.";
  return earlier ? commands : `${where}. ${commands}`;
}

export interface ShortStatus {
  readonly facts: ChatFacts;
  readonly toolset: ToolsetReadiness | null;
  readonly summary: NativeChatChildSummary | null;
  readonly context: ChatContextReading | null;
  /** Null before the first answer. */
  readonly commands: { readonly resume: string; readonly check: string } | null;
}

/** Prose is `say`, a line with a command is `copy`: it stays in one piece. */
export type StatusLine = { readonly say: string } | { readonly copy: string };

export function shortStatus(status: ShortStatus): StatusLine[] {
  const { facts, toolset, summary, commands } = status;
  const { workspace, route, plan } = facts, { earlier } = chatRuleNotice(workspace, route.guide.agentId, route.tools);
  const may = limits(toolset, earlier !== undefined), month = monthLine(workspace, terminalPerson(workspace), route);
  return [
    { say: `AI: ${aiInWords(route)}. ${whoGetsWords(facts)}` },
    { say: `Folder: ${workspace}` },
    ...(facts.folderCopy === undefined ? [] : [{ say: inCopyWords(workspace, facts.folderCopy) }]),
    { say: `Your yes: ${plan ?? earlier ?? whoSaysYes(route)}` },
    ...(may === null ? [] : [{ say: `Limits: ${may}` }]),
    ...chatLimitLines(route, true).map(say => ({ say })),
    { say: `How full: ${filled(status)}` },
    { say: `Used: ${summary === null ? "no answer yet" : usageInWords(summary.usage, costsNothing(workspace, route))}.${month === null ? "" : ` ${month}`}` },
    ...(commands === null ? [{ say: "Nothing is recorded yet. The record begins with your first question." }]
      : [{ copy: `Go on later: ${commands.resume}` }, { copy: `Check the record: ${commands.check}` }]),
    { say: "/status all shows every detail." }
  ];
}

/** What a person reads when they leave: what the AI did, what it used, how to go on and how to check. */
export function shortEnd(summary: NativeChatChildSummary | null, receipt: string | null, commands: { readonly resume: string; readonly check: string }, free: boolean): StatusLine[] {
  const last = summary?.endings.at(-1)?.reason;
  return [
    ...(receipt === null ? [] : [{ say: receipt }]),
    ...(last === undefined || last === "complete" ? [] : [{ say: "The last answer did not come to its end." }]),
    ...(summary === null ? [] : [{ say: `Used in this chat: ${usageInWords(summary.usage, free)}.` }]),
    { copy: `Go on in this folder: ${commands.resume}` },
    { copy: `Check the record: ${commands.check}` }
  ];
}
