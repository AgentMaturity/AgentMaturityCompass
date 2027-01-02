/**
 * What the nine cards read together, each thing once and only when a card asks for it. Everything here is opened for reading: the
 * record of the last seven days, the signed rules, the agents, the stops. Counts come from the rows as they stand; a card never
 * checks the whole record, because that takes long, so it never says that the record was checked.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readA4Store } from "../../a4/a4Store.js";
import type { A4ProjectRow } from "../../a4/a4Schema.js";
import { excludeFromLiveTraffic } from "../../budgets/measuredUsage.js";
import { eventMeta } from "../../claims/evidenceProvenance.js";
import { activeFreezeStatus } from "../../drift/freezeEngine.js";
import { columns, opened, typeOf, type Summary } from "../../evidence/recordList.js";
import { refusedStep } from "../../evidence/recordWords.js";
import { listAgents, loadAgentConfig } from "../../fleet/registry.js";
import { openLedger, type Ledger } from "../../ledger/ledger.js";
import { killSwitchStatus } from "../../runtime/killSwitch.js";
import { getApprovalInboxItem } from "../../approvals/approvalInbox.js";
import { listApprovalRequests } from "../../approvals/approvalChainStore.js";
import type { SurfaceCard, SurfaceStep } from "../card.js";
import type { SurfaceQuestion } from "../surfaceCards.js";

/** What a reader answers. The rest of a card is the same for all of them. */
export type Answer = Omit<SurfaceCard, "surface" | "agentId" | "page">;

export interface AgentWeek {
  chats: number; steps: number; changes: number; commands: number; pages: number; refused: number;
  /** The last step that it took: the name of the tool. */
  last: { readonly at: number; readonly tool: string } | null;
  /** An answer is on its way now. */
  working: boolean;
}
export interface Look extends SurfaceQuestion {
  readonly now: number;
  /** AMC was set up in this folder. */
  readonly set: boolean;
  readonly agents: () => readonly string[];
  /** The last seven days of each agent. Null: there is no record that can be read. */
  readonly week: () => ReadonlyMap<string, AgentWeek> | null;
  readonly waiting: (agentId: string) => number;
  readonly stopped: (agentId: string) => boolean;
  /** Null: AMC cannot check them. */
  readonly projects: () => readonly A4ProjectRow[] | null;
}

const DAY = 86_400_000;
const WEEK = 7 * DAY, STILL_HERE = 90_000, NOBODY: AgentWeek = { chats: 0, steps: 0, changes: 0, commands: 0, pages: 0, refused: 0, last: null, working: false };
export const quietWeek = (): AgentWeek => ({ ...NOBODY });
/** The records behind the number of refusals, one by one. */
export const seeRefused = ({ agentId, now }: Look): SurfaceStep => ({ label: "See what was refused", page: `./evidence?agent=${encodeURIComponent(agentId)}&kind=refused&since=${now - WEEK}` });

const CHANGES = new Set(["fs.write", "fs.edit", "apply_patch"]), COMMANDS = new Set(["bash", "job_start"]), PAGES = new Set(["web_fetch", "web_search"]);
const word = (value: unknown): string => typeof value === "string" ? value : "";

function once<T>(read: () => T): () => T {
  let kept: { readonly value: T } | null = null;
  return () => (kept ??= { value: read() }).value;
}
function reading<T>(workspace: string, read: (ledger: Ledger) => T): T | null {
  try {
    const ledger = openLedger(workspace, { readonly: true, existingOnly: true });
    try { ledger.db.pragma("busy_timeout = 100"); return ledger.db.transaction(() => read(ledger))(); } finally { ledger.close(); }
  } catch { return null; }
}

/** One pass over the rows of the last seven days that count, oldest first. */
function readWeek(workspace: string, now: number): Map<string, AgentWeek> | null {
  return reading(workspace, ({ db }) => {
    const since = now - WEEK, agents = new Map<string, AgentWeek>(), chats = new Map<string, { agent: string; helper: boolean; open: boolean }>();
    const calls = new Map<string, string>(), tests = new Set<string>();
    const of = (agent: string): AgentWeek => { const had = agents.get(agent) ?? quietWeek(); agents.set(agent, had); return had; };
    const started = db.prepare(`SELECT ${columns} FROM evidence_events WHERE event_type='session/open' AND session_id IN (SELECT DISTINCT session_id FROM evidence_events WHERE ts>=?)`);
    for (const item of started.iterate(since)) {
      const row = opened(workspace, item as Summary), meta = eventMeta(row), agent = word(meta.agentId);
      if (excludeFromLiveTraffic(row, meta)) tests.add(row.session_id);
      else if (agent !== "") chats.set(row.session_id, { agent, helper: false, open: false });
    }
    // Rows whose details are closed with a key say their kind only after they were opened, so all of those are read.
    const rows = db.prepare(`SELECT ${columns} FROM evidence_events WHERE ts>=? AND (event_type IN ('tool/call','tool/result','turn/start','turn/seal','session/release','session/open','agent_delegation_started')
      OR (event_type='audit' AND (meta_json LIKE '%_DENIED"%' OR meta_json LIKE '%_REFUSED"%' OR meta_json LIKE '%_BLOCKED"%' OR meta_json LIKE '%"deny"%' OR meta_json LIKE '%__amcProtectedMetaV1%'))) ORDER BY rowid`);
    for (const item of rows.iterate(since)) {
      const row = opened(workspace, item as Summary), type = typeOf(row), meta = eventMeta(row), chat = chats.get(row.session_id);
      if (type === "agent_delegation_started") { const helper = chats.get(word(meta.childSessionId)); if (helper !== undefined) helper.helper = true; continue; }
      if (chat === undefined) {
        const agent = word(meta.agentId);
        if (agent !== "" && !tests.has(row.session_id) && refusedStep(type, meta, false) && !excludeFromLiveTraffic(row, meta)) of(agent).refused++;
        continue;
      }
      const counts = of(chat.agent);
      if (type === "turn/start") chat.open = true;
      else if (type === "turn/seal" || type === "session/release") chat.open = false;
      else if (type === "tool/call") { counts.steps++; counts.last = { at: row.ts, tool: word(meta.toolName) }; calls.set(word(meta.toolCallId), word(meta.toolName)); }
      else if (type === "tool/result") {
        const tool = calls.get(word(meta.toolCallId)) ?? "";
        if (refusedStep(type, meta, true)) counts.refused++;
        else if (CHANGES.has(tool)) { if (meta.outcome === "OK") counts.changes++; }
        else if (COMMANDS.has(tool)) counts.commands++;
        else if (PAGES.has(tool) && meta.outcome === "OK") counts.pages++;
      }
    }
    const lately = db.prepare("SELECT 1 FROM evidence_events WHERE session_id=? AND ts>=? LIMIT 1");
    for (const [id, { agent, helper, open }] of chats) {
      if (!helper) of(agent).chats++;
      if (open && lately.get(id, now - STILL_HERE) !== undefined) of(agent).working = true;
    }
    return agents;
  });
}

/** Requests of steps that still wait for a yes or a no. */
function waitingFor(workspace: string, agentId: string, now: number): number {
  try {
    return listApprovalRequests({ workspace, agentId }).filter(({ expiresTs, approvalRequestId }) => {
      if (expiresTs <= now) return false;
      try { return getApprovalInboxItem({ workspace, agentId, approvalRequestId }).status === "PENDING"; } catch { return false; }
    }).length;
  } catch { return 0; }
}

export function lookAt(question: SurfaceQuestion, now = Date.now()): Look {
  const { workspace } = question, waiting = new Map<string, number>(), stopped = new Map<string, boolean>();
  const kept = <T>(all: Map<string, T>, id: string, read: () => T): T => { const had = all.get(id) ?? read(); all.set(id, had); return had; };
  // A stop that AMC cannot check counts as a stop of everything, as at every step. Looking at it raises no alarm of its own.
  const allStopped = once(() => { try { return killSwitchStatus(workspace, undefined, false).unverifiable.length > 0; } catch { return true; } });
  return { ...question, now, set: existsSync(join(workspace, ".amc")),
    agents: once(() => { if (question.ownAgentOnly) return [question.agentId]; try { return [...new Set(["default", ...listAgents(workspace).map(({ id }) => id)])]; } catch { return ["default"]; } }),
    week: once(() => {
      const week = readWeek(workspace, now);
      if (week === null && question.ownAgentOnly) throw new Error("AMC cannot read the record.");
      return week;
    }),
    waiting: (agentId) => kept(waiting, agentId, () => waitingFor(workspace, agentId, now)),
    stopped: (agentId) => kept(stopped, agentId, () => { try { return allStopped() || activeFreezeStatus(workspace, agentId).active; } catch { return true; } }),
    projects: once(() => reading(workspace, (ledger) => {
      const projects = readA4Store(ledger).listProjects();
      return question.ownAgentOnly ? projects.filter(row => row.agent_id === question.agentId) : projects;
    })) };
}

export const many = (count: number, one: string, more = `${one}s`): string => `${count} ${count === 1 ? one : more}`;
export const day = (at: number): string => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
/** The name that its owner gave it, as the pages show it. */
export function nameOf(workspace: string, agentId: string): string {
  try { return loadAgentConfig(workspace, agentId).agentName; } catch { return agentId === "default" ? "Default Agent" : agentId; }
}
