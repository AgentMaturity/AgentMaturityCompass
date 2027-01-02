import { basename } from "node:path";
import chalk from "chalk";
import { wantedSites } from "../rules/commandSites.js";
import { notGiven } from "../rules/fenceLimits.js";
import { namesWithValue } from "../sandbox/commandNames.js";
import { reachedList } from "../sandbox/egress/reachedList.js";
import { siteOrGroup } from "../sandbox/egress/siteSets.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { readEventPayload } from "../session/eventPayload.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { commandEnd, type CommandEnd } from "../tools/commandEnd.js";
import { sha256Hex } from "../utils/hash.js";
import type { EvidenceEvent } from "../types.js";
import { refusedWords } from "./refusedWords.js";

const OUTCOMES = new Set(["OK", "ERROR", "DENIED", "CANCELLED", "TOOL_OUTCOME_UNKNOWN"]);
const MAX_RESULTS = 12;
const TARGET_KEYS = ["path", "file_path", "command", "cmd", "url", "pattern", "query", "name", "search", "file", "folder", "goal"];
const SIMULATED = "\nsimulated, not executed: ";

/** The call that AMC only simulated, by its signed row, or null. A tool that only reads does its work all the same. What an output says about it never counts. */
export function simulatedCall(meta: Readonly<Record<string, unknown>>): string | null {
  return meta.auditType === "TOOL_CALL_ALLOWED" && meta.effectiveMode === "SIMULATE" && meta.actionClass !== "READ_ONLY" && typeof meta.callId === "string" ? meta.callId : null;
}
/** Why a call was only simulated: what AMC wrote behind its output. */
export function simulatedReason(text: string): string {
  const at = text.lastIndexOf(SIMULATED);
  return at < 0 ? "" : redactSecrets(text.slice(at + SIMULATED.length), type => `[REDACTED:${type}]`).redacted.trim();
}

function short(text: string, max: number): string {
  const flat = escapeTerminalControls(text.replace(/\s+/g, " ").trim());
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** A payload's text, or why it is not shown (missing, pruned, or bytes that do not match the signed digest). */
export function readText(workspace: string, event: EvidenceEvent): { text: string } | { problem: string } {
  const payload = readEventPayload(workspace, event);
  if (payload.status !== "ok") return { problem: `recorded output ${payload.status}` };
  if (sha256Hex(payload.bytes) !== event.payload_sha256) return { problem: "recorded output failed its digest check, so it is not shown" };
  return { text: payload.bytes.toString("utf8") };
}
function payloadText(workspace: string, event: EvidenceEvent): string | null {
  const read = readText(workspace, event);
  return "text" in read ? read.text : null;
}

/** The arguments of a recorded call; empty when they cannot be read. */
export function callArguments(workspace: string, event: EvidenceEvent | undefined): Record<string, unknown> {
  const text = event === undefined ? null : payloadText(workspace, event);
  if (text === null) return {};
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (parsed === null || typeof parsed !== "object") return {};
    return typeof parsed.arguments === "object" && parsed.arguments !== null ? parsed.arguments as Record<string, unknown> : parsed;
  } catch { return {}; }
}

/** The one argument a person recognises a call by (its path, command or URL), from the recorded call. Of a search, the words. */
export function callTarget(workspace: string, event: EvidenceEvent | undefined, max = 60): string {
  const args = callArguments(workspace, event);
  const key = typeof args.pattern === "string" ? "pattern" : TARGET_KEYS.find(name => typeof args[name] === "string");
  if (key === undefined) return "";
  // A file outside the workspace is named with its folder, because many folders hold a file of the same name.
  const said = String(args[key]), folder = typeof args.folder === "string" ? basename(args.folder) : "";
  const target = folder && key === "file" ? `${folder}/${said}` : folder && key === "search" ? `${said} in ${folder}` : said;
  return short(redactSecrets(target, type => `[REDACTED:${type}]`).redacted, max);
}

/** What the end of a command means, and the names in the command and its output that have a value where AMC runs. */
interface FailedCommand { readonly end: CommandEnd | null; readonly names: readonly string[] }
// An open chat is read again and again, and what a recorded end means does not change.
const meanings = new Map<string, FailedCommand>();
const MAX_MEANINGS = 1_000;

/** Takes the checked rows of a chat in their order, and gives something at the result of a command that ended with another number than 0. */
function failedCommands(workspace: string): (row: EvidenceEvent) => FailedCommand | null {
  const calls = new Map<unknown, EvidenceEvent>();
  return row => {
    if (row.event_type !== "tool/call" && row.event_type !== "tool/result") return null;
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>, id = meta.toolCallId;
    if (row.event_type === "tool/call") { calls.delete(id); if (meta.toolName === "bash") calls.set(id, row); return null; }
    const call = calls.get(id);
    if (call === undefined || meta.outcome !== "ERROR" || typeof meta.exitCode !== "number" || meta.exitCode === 0) return null;
    const known = meanings.get(row.event_hash);
    if (known !== undefined) return known;
    const read = readText(workspace, row), args = callArguments(workspace, call);
    if ("problem" in read) return null;
    const failed = { end: commandEnd({ args, exitCode: meta.exitCode, output: read.text }), names: namesWithValue(`${String(args.command)}\n${read.text}`) };
    meanings.set(row.event_hash, failed);
    if (meanings.size > MAX_MEANINGS) meanings.delete(meanings.keys().next().value!);
    return failed;
  };
}
/** Takes the checked rows of a chat in their order. At the result of a command that ended with another number than 0 it says what that means, or null. */
export function commandEnds(workspace: string): (row: EvidenceEvent) => CommandEnd | null {
  const failed = failedCommands(workspace);
  return row => failed(row)?.end ?? null;
}
/** The same for the names in a failed command that have a value where AMC runs, while commands do not get it. Never a value. */
export function valuesMissed(workspace: string): (row: EvidenceEvent) => readonly string[] {
  const failed = failedCommands(workspace);
  return row => notGiven(workspace, failed(row)?.names ?? []);
}
/** One line for each of these names, for a person at a terminal. */
const missedLines = (names: readonly string[]): string[] =>
  names.map(name => `${name} has a value here, but commands do not get it. An owner changes that in the chat: /rules value ${name}`);

/** First non-empty line of a result, and how many more lines it had. */
function firstLine(text: string): string {
  let body = text;
  try { const parsed: unknown = JSON.parse(text); if (typeof parsed !== "string") body = JSON.stringify(parsed); else body = parsed; } catch { /* plain text */ }
  const lines = body.split("\n").filter(line => line.trim() !== "");
  if (lines.length === 0) return "no output";
  return `${short(lines[0]!, 100)}${lines.length > 1 ? chalk.dim(` (+${lines.length - 1} more line${lines.length === 2 ? "" : "s"})`) : ""}`;
}

/** A command of this turn wanted a web site that is closed: which one, from the signed rows, and what the owner types here to open it. */
function closedSites(workspace: string, sessionId: string, turn: readonly EvidenceEvent[]): string[] {
  const stopped = turn.some(({ event_type: type, meta_json: meta }) => { if (type !== "audit") return false; const about = JSON.parse(meta) as Record<string, unknown>; return about.auditType === "NATIVE_SHELL_EGRESS" && about.decision === "deny"; });
  const names = stopped ? wantedSites(workspace, reachedList(workspace, { sessionId }).sites) : [];
  return names.length === 0 ? [] : [`A command could not reach ${escapeTerminalControls(names.join(", "))}.`,
    chalk.dim(`To let commands reach ${names.length === 1 ? "it" : "them"}, an owner types: /rules reach ${escapeTerminalControls([...new Set(names.map(siteOrGroup))].join(" "))}`)];
}

/** A command of this turn wanted to start a server, which is switched off here. A command could print these words itself, and they give no right. */
function closedServers(workspace: string, turn: readonly EvidenceEvent[], toolOf: (id: string) => string | undefined): string[] {
  const wanted = turn.some(row => row.event_type === "tool/result" && ["bash", "job_output"].includes(toolOf(String((JSON.parse(row.meta_json) as { toolCallId?: unknown }).toolCallId)) ?? "")
    && /(?:^|\n|\\n)amc: commands start no servers here\./.test(payloadText(workspace, row) ?? ""));
  return wanted ? ["A command wanted to start a server, and commands start no servers here.", chalk.dim("To let commands start servers, an owner types this in another terminal in this folder: amc sandbox servers on")] : [];
}

/**
 * One line per tool call of the session's latest turn: what was called, on what, and its recorded result or failure.
 * `shown` names the calls that the person saw already, while the AI worked. Read-only: the reader takes no writer. A tool outcome never establishes task completion.
 */
export function renderNativeInteractiveToolResults(workspace: string, sessionId: string, shown: ReadonlySet<string> = new Set()): string[] {
  try {
    // Authenticate metadata before trusting tool identity, outcome or payload paths.
    const events = loadSessionEventHistory({ workspace, sessionId }).events;
    let turn: number | null = null;
    for (const event of events) if (event.event_type === "turn/start") turn = extractEnvelope(event.meta_json)?.turn ?? null;
    if (turn === null) return [];
    const current = events.filter(event => extractEnvelope(event.meta_json)?.turn === turn);
    const calls = new Map<string, { name: string; event: EvidenceEvent }>(), simulated = new Set<string>(), ends = commandEnds(workspace), missed = valuesMissed(workspace), ended = new Map<string, CommandEnd>();
    for (const event of current) {
      const end = ends(event);
      if (end !== null) ended.set(event.id, end);
      if (event.event_type === "audit") { const id = simulatedCall(JSON.parse(event.meta_json) as Record<string, unknown>); if (id !== null) simulated.add(id); }
      if (event.event_type !== "tool/call") continue;
      const meta = JSON.parse(event.meta_json) as { toolCallId?: unknown; toolName?: unknown };
      if (typeof meta.toolCallId === "string" && typeof meta.toolName === "string") calls.set(meta.toolCallId, { name: meta.toolName, event });
    }
    const results = current.filter(event => event.event_type === "tool/result" && !shown.has(String((JSON.parse(event.meta_json) as { toolCallId?: unknown }).toolCallId)));
    const lines = results.slice(-MAX_RESULTS).map(event => {
      const meta = JSON.parse(event.meta_json) as { toolCallId?: unknown; outcome?: unknown; exitCode?: unknown; timedOut?: unknown };
      const call = typeof meta.toolCallId === "string" ? calls.get(meta.toolCallId) : undefined;
      const target = callTarget(workspace, call?.event);
      const head = `${escapeTerminalControls(call?.name ?? "unnamed tool")}${target === "" ? "" : ` ${target}`}`;
      const outcome = typeof meta.outcome === "string" && OUTCOMES.has(meta.outcome) ? meta.outcome : "TOOL_OUTCOME_UNKNOWN";
      const read = readText(workspace, event);
      const exit = Number.isSafeInteger(meta.exitCode) ? `exit ${String(meta.exitCode)}${meta.timedOut === true ? ", timed out" : ""}: ` : meta.timedOut === true ? "timed out: " : "";
      const spillRef = extractSpillRef(event.meta_json);
      const spill = spillRef === null ? "" : chalk.dim(spillRef.locator === null ? " (preview only; the full output was not kept)"
        : ` (preview only; full output: session.spill_read ${escapeTerminalControls(spillRef.locator)})`);
      if ("problem" in read) return `  ${chalk.yellow("?")} ${head} · ${outcome === "OK" ? "ok" : outcome} · ${read.problem}`;
      const text = read.text;
      if (outcome === "OK" && simulated.has(String(meta.toolCallId))) return `  ${chalk.yellow("○")} ${head} · simulated, not run: ${short(simulatedReason(text), 240)}`;
      if (outcome === "OK") return `  ${chalk.green("✓")} ${head} · ${exit}${firstLine(text)}${spill}`;
      // A refusal is shown whole (UX-03): its reason, a hook's own words included, is what a person acts on.
      if (outcome === "DENIED") {
        const said = redactSecrets(text, (type) => `[REDACTED:${type}]`).redacted;
        return `  ${chalk.red("✗")} ${head} · denied: ${short(refusedWords(said, workspace) ?? said.replace(/^\[amc\] /, ""), 2000)}`;
      }
      const end = ended.get(event.id);
      if (end !== undefined) return end.fine ? `  ${chalk.green("✓")} ${head} · ${end.words}${spill}` : `  ${chalk.red("✗")} ${head} · failed: exit ${String(meta.exitCode)}, and ${end.words}`;
      const word = outcome === "CANCELLED" ? "cancelled" : outcome === "ERROR" ? "failed" : "outcome unknown";
      return `  ${chalk.red("✗")} ${head} · ${word}: ${exit}${firstLine(text)}${spill}`;
    });
    lines.push(...closedSites(workspace, sessionId, current), ...closedServers(workspace, current, id => calls.get(id)?.name), ...missedLines([...new Set(current.flatMap(missed))]));
    if (results.length > MAX_RESULTS) lines.unshift(chalk.dim(`  (${results.length - MAX_RESULTS} earlier tool calls in this turn not shown; /inspect lists them)`));
    return lines;
  } catch (error) {
    return [`Tool results unavailable: ${short(error instanceof Error ? error.message : "recorded evidence could not be read", 200)}. No output was inferred.`];
  }
}
