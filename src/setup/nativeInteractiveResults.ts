import chalk from "chalk";
import { wantedSites } from "../rules/commandSites.js";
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
  return key === undefined ? "" : short(redactSecrets(String(args[key]), type => `[REDACTED:${type}]`).redacted, max);
}

// An open chat is read again and again, and what a recorded end means does not change.
const meanings = new Map<string, CommandEnd | null>();
const MAX_MEANINGS = 1_000;

/** Takes the checked rows of a chat in their order. At the result of a command that ended with another number than 0 it says what that means, or null. */
export function commandEnds(workspace: string): (row: EvidenceEvent) => CommandEnd | null {
  const calls = new Map<unknown, EvidenceEvent>(), fenced = new Set<unknown>();
  return row => {
    const fence = row.event_type === "audit" && row.meta_json.includes("NATIVE_SHELL_CONFINEMENT");
    if (!fence && row.event_type !== "tool/call" && row.event_type !== "tool/result") return null;
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>, id = meta.toolCallId;
    // A command on another computer is fenced there, and nothing is known about its folders.
    if (fence) { if (meta.auditType === "NATIVE_SHELL_CONFINEMENT" && meta.confined === true && meta.remote === undefined) fenced.add(meta.callId); return null; }
    if (row.event_type === "tool/call") { calls.delete(id); fenced.delete(id); if (meta.toolName === "bash") calls.set(id, row); return null; }
    const call = calls.get(id);
    if (call === undefined || meta.outcome !== "ERROR" || typeof meta.exitCode !== "number" || meta.exitCode === 0) return null;
    const known = meanings.get(row.event_hash);
    if (known !== undefined) return known;
    const read = readText(workspace, row), end = "text" in read ? commandEnd({ args: callArguments(workspace, call), exitCode: meta.exitCode, output: read.text, fenced: fenced.has(id) }) : null;
    meanings.set(row.event_hash, end);
    if (meanings.size > MAX_MEANINGS) meanings.delete(meanings.keys().next().value!);
    return end;
  };
}

/** First non-empty line of a result, and how many more lines it had. */
function firstLine(text: string): string {
  let body = text;
  try { const parsed: unknown = JSON.parse(text); if (typeof parsed !== "string") body = JSON.stringify(parsed); else body = parsed; } catch { /* plain text */ }
  const lines = body.split("\n").filter(line => line.trim() !== "");
  if (lines.length === 0) return "no output";
  return `${short(lines[0]!, 100)}${lines.length > 1 ? chalk.dim(` (+${lines.length - 1} more line${lines.length === 2 ? "" : "s"})`) : ""}`;
}

/** A command of this turn wanted a web site that is closed: which one, from the signed rows, and what the owner types to open it. */
function closedSites(workspace: string, sessionId: string, turn: readonly EvidenceEvent[]): string[] {
  const stopped = turn.some(({ event_type: type, meta_json: meta }) => { if (type !== "audit") return false; const about = JSON.parse(meta) as Record<string, unknown>; return about.auditType === "NATIVE_SHELL_EGRESS" && about.decision === "deny"; });
  const names = stopped ? wantedSites(workspace, reachedList(workspace, { sessionId }).sites) : [];
  return names.length === 0 ? [] : [`A command could not reach ${escapeTerminalControls(names.join(", "))}.`,
    chalk.dim(`To let commands reach it, an owner types this in another terminal in this folder: amc sandbox sites add ${escapeTerminalControls([...new Set(names.map(siteOrGroup))].join(" "))}`)];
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
    const calls = new Map<string, { name: string; event: EvidenceEvent }>(), simulated = new Set<string>(), ends = commandEnds(workspace), ended = new Map<string, CommandEnd>();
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
      if (outcome === "DENIED") return `  ${chalk.red("✗")} ${head} · denied: ${short(redactSecrets(text.replace(/^\[amc\] /, ""), (type) => `[REDACTED:${type}]`).redacted, 2000)}${
        /^\[amc\] guard denied: daily tool budget exhausted for /.test(text) ? ". amc budgets status shows the numbers for a day. An owner can change them." : ""}`;
      const end = ended.get(event.id);
      if (end !== undefined) return end.fine ? `  ${chalk.green("✓")} ${head} · ${end.words}${spill}` : `  ${chalk.red("✗")} ${head} · failed: exit ${String(meta.exitCode)}, and ${end.words}`;
      const word = outcome === "CANCELLED" ? "cancelled" : outcome === "ERROR" ? "failed" : "outcome unknown";
      return `  ${chalk.red("✗")} ${head} · ${word}: ${exit}${firstLine(text)}${spill}`;
    });
    lines.push(...closedSites(workspace, sessionId, current));
    if (results.length > MAX_RESULTS) lines.unshift(chalk.dim(`  (${results.length - MAX_RESULTS} earlier tool calls in this turn not shown; /inspect lists them)`));
    return lines;
  } catch (error) {
    return [`Tool results unavailable: ${short(error instanceof Error ? error.message : "recorded evidence could not be read", 200)}. No output was inferred.`];
  }
}
