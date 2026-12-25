/**
 * What a tool program did in this folder in the last 30 days, counted from AMC's signed record (docs/NATIVE_MCP.md). The
 * record is checked first. When it does not check out there are no numbers, and chats that cannot be read are named.
 * Reading signs nothing.
 */
import type { Command } from "commander";
import { personAnswered } from "../evidence/recordStrength.js";
import { metaOf } from "../session/sessionRewind.js";
import { loadListableSessionHistory, type SessionEventHistory } from "../session/sessionEventHistory.js";
import { jsonForTerminal, shownServerText } from "./mcpAddReview.js";
import { listScopedMcpConfigs, McpScopeError, scopedMcpDirs } from "./mcpScopes.js";
import { fail } from "./mcpScopesCli.js";
import { nativeMcpToolName } from "./nativeMcpClient.js";

const DAYS = 30;
/** Each call ends in one of these. `stopped`: a rule stopped it. `tried`: only checked, the program was never called. `brokenOff`: AMC does not know how it ended. */
const ENDS = ["used", "failed", "saidNo", "noAnswer", "stopped", "tried", "brokenOff"] as const;
type Counts = Record<(typeof ENDS)[number], number>;
const REASONS = { changed: "changed", "wants a sign-in": "signIn", "did not start": "didNotStart", "refused before the start": "refused" } as const;
export interface McpUses {
  readonly id: string;
  readonly days: number;
  readonly since: string;
  /** `name` is the program's own word for the tool. The settings can have lost it since. */
  readonly tools: readonly (Readonly<Counts> & { readonly name: string | null; readonly amcName: string })[];
  /** How often AMC found that it offers something else than at the yes, or that its program file is another one. */
  readonly changed: number;
  /** Chats that went on without it, by the reason. */
  readonly without: Readonly<Record<(typeof REASONS)[keyof typeof REASONS], number>>;
  /** Parts of the record, of any time, that AMC cannot read, so nothing of them is in the numbers. */
  readonly unreadable: number;
  /** One for this folder and one only for you have this name, and the record holds only the name. */
  readonly two: boolean;
}

/** One entry for each call of a tool whose name fits, with how it ended. */
function callsOf(events: SessionEventHistory["events"], prefix: string): { readonly tool: string; readonly ts: number; end: keyof Counts }[] {
  const calls = new Map<string, { readonly tool: string; readonly ts: number; end: keyof Counts }>(), asked = new Map<string, string>(), tried = new Set<string>();
  for (const row of events) {
    const m = metaOf(row), keyOf = (from: Record<string, unknown>, id: unknown) => JSON.stringify([row.session_id, from.turn, from.step, id]), key = keyOf(m, m.toolCallId), call = calls.get(key);
    if (row.event_type === "tool/call" && typeof m.toolName === "string" && m.toolName.startsWith(prefix) && /^[a-f0-9]{16}$/.test(m.toolName.slice(prefix.length))) calls.set(key, { tool: m.toolName, ts: row.ts, end: "brokenOff" });
    else if (row.event_type === "audit" && m.auditType === "TOOL_CALL_ALLOWED" && m.effectiveMode === "SIMULATE") tried.add(keyOf((m.ownerStep ?? m) as Record<string, unknown>, m.callId));
    else if (row.event_type === "approval/request") asked.set(`${row.session_id} ${String(m.approvalId)}`, key);
    else if (row.event_type === "approval/answer" && m.answer !== "allow") {
      const about = calls.get(asked.get(`${row.session_id} ${String(m.approvalId)}`) ?? "");
      if (about) about.end = personAnswered(m) ? "saidNo" : "noAnswer";
    } else if (row.event_type === "tool/result" && call) {
      if (m.outcome === "DENIED") { if (call.end === "brokenOff") call.end = "stopped"; }
      else if (m.outcome === "OK") call.end = tried.has(key) ? "tried" : "used";
      else if (m.outcome === "ERROR") call.end = "failed";
    }
  }
  return [...calls.values()];
}

export function mcpUses(workspace: string, name: string, credentialsHome?: string, now = Date.now()): McpUses {
  const [, scope, id] = /^(?:(user|project):)?([a-zA-Z0-9_-]{1,32})$/.exec(name) ?? [], since = now - DAYS * 86_400_000;
  const saved = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, credentialsHome)).entries.filter(entry => entry.id === id);
  let read: ReturnType<typeof loadListableSessionHistory>;
  try { read = loadListableSessionHistory(workspace); }
  catch { throw new McpScopeError("AMC could not check the record, so it shows no numbers.", "mcp-record-unchecked"); }
  const calls = id === undefined ? [] : callsOf(read.history.events, `mcp_${id}_`);
  const about = read.history.events.map(row => ({ row, m: metaOf(row) })).filter(({ m }) => m.auditType === "NATIVE_MCP_PIN" && m.serverId === id);
  // A program that is removed keeps its place in the record, and somebody who checks may ask for it.
  if (id === undefined || (saved.length === 0 && calls.length === 0 && about.length === 0) || (scope !== undefined && saved.length > 0 && !saved.some(entry => entry.scope === scope))) {
    throw new McpScopeError(`AMC knows no tool program with the name ${shownServerText(name, 80)}. See them: amc mcp list`, "mcp-scope-missing");
  }
  const names = new Map(saved.flatMap(({ config }) => [...config.grants ?? [], ...config.pin?.catalog.tools ?? []]).map(tool => [nativeMcpToolName(id, tool.name), tool.name]));
  const tools = new Map<string, Counts>(), without = { changed: 0, signIn: 0, didNotStart: 0, refused: 0 };
  for (const { tool, ts, end } of calls) if (ts >= since) {
    const before = tools.get(tool) ?? Object.fromEntries(ENDS.map(one => [one, 0])) as Counts;
    tools.set(tool, { ...before, [end]: before[end] + 1 });
  }
  let changed = 0;
  for (const { row, m } of about) if (row.ts >= since) {
    // The chat that went on with the unchanged tools writes the same status once more, without a list.
    if ((m.status === "catalog-mismatch" && Array.isArray(m.changed)) || (m.status === "launch-refused" && m.reason !== "unavailable")) changed += 1;
    if (m.status === "left-out" && Object.hasOwn(REASONS, String(m.reason))) without[REASONS[m.reason as keyof typeof REASONS]] += 1;
  }
  return { id, days: DAYS, since: new Date(since).toISOString(), changed, without, unreadable: read.unreadable.length, two: saved.length > 1,
    tools: [...tools].map(([amcName, counts]) => ({ name: names.get(amcName) ?? null, amcName, ...counts })).sort((a, b) => Number(a.name === null) - Number(b.name === null) || (a.name ?? a.amcName).localeCompare(b.name ?? b.amcName)) };
}

const times = (count: number) => count === 1 ? "once" : count === 2 ? "twice" : `${count} times`, chats = (count: number) => count === 1 ? "One chat" : `${count} chats`;
const WORDS: Readonly<Record<keyof Counts, (n: string) => string>> = { used: n => `Used ${n}.`, failed: n => `Did not work ${n}.`, saidNo: n => `Somebody said no ${n}.`, noAnswer: n => `Nobody answered ${n}.`,
  stopped: n => `A rule stopped it ${n}.`, tried: n => `Only tried out ${n}, the program was not called.`, brokenOff: n => `Broken off ${n}, so AMC does not know how it ended.` };
/** The same words for the terminal and the page. */
export function mcpUseWords({ id, days, tools, changed, without, unreadable, two }: McpUses): { readonly tools: readonly { readonly name: string; readonly says: string }[]; readonly notes: readonly string[] } {
  const note = (count: number, words: string) => count === 0 ? [] : [`${chats(count)} went on without it, because it ${words}.`];
  return {
    tools: tools.map(({ name, amcName, ...counts }) => ({ name: name === null ? `${amcName}, which is not in its settings any more` : shownServerText(name, 80),
      says: ENDS.flatMap(end => counts[end] > 0 ? [WORDS[end](times(counts[end]))] : []).join(" ") })),
    notes: [...tools.length === 0 ? [`No AI used it here in the last ${days} days.`] : [], ...changed > 0 ? [`AMC found ${times(changed)} that it had changed since your yes.`] : [],
      ...note(without.didNotStart, "did not start"), ...note(without.changed, "had changed"), ...note(without.signIn, "wanted a sign-in"), ...note(without.refused, "was not allowed or its settings had changed"),
      ...two ? [`Two programs are called ${id}, one for this folder and one only for you. The numbers are for both together.`] : [],
      ...unreadable > 0 ? [`AMC could not read ${unreadable === 1 ? "one part" : `${unreadable} parts`} of the record. What stands there is not in these numbers.`] : []]
  };
}

export function registerMcpUsesCommand(mcp: Command): void {
  mcp.command("uses <name>")
    .description("Count what an MCP server did in this folder in the last 30 days, from the signed record")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action((name: string, opts: { credentialsHome?: string; json?: boolean }) => {
      try {
        const uses = mcpUses(process.cwd(), name, opts.credentialsHome);
        if (opts.json) { console.log(jsonForTerminal({ ok: true, ...uses })); return; }
        const { tools, notes } = mcpUseWords(uses);
        console.log(`${uses.id}, the last ${uses.days} days in this folder, from the signed record:`);
        for (const { name: tool, says } of tools) console.log(`  ${tool}: ${says}`);
        for (const words of notes) console.log(`  ${words}`);
      } catch (error) { fail(error, opts.json === true); }
    });
}
