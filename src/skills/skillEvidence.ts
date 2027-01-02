import { resolve, sep } from "node:path";
import { z } from "zod";
import { toolsClosedWith } from "../agent/nativeToolCapabilities.js";
import type { FileCheckpoint } from "../tools/builtin/fileCheckpoint.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { SessionService } from "../session/sessionService.js";
import { commandFolderIn } from "./skillCatalog.js";
import { scanSkill } from "./skillPrompt.js";
import { markSkills, realSkillPath } from "./skillTrustStore.js";
import type { GovernedSkill, GovernedSkillCatalog } from "./skillTiers.js";

/**
 * HP-29 evidence: one signed row per session with what discovery decided (each loadable skill with its tier, source and
 * digests; each held one with its state), the `NATIVE_SKILL_LOAD` rows skill.load already writes (now with tier, scope
 * and tree digest), and how `amc session show` reads both back. Names and paths only: never a description or body.
 */
const SKILL_DISCOVERY_AUDIT = "NATIVE_SKILL_DISCOVERY";
const SKILL_LOAD_AUDIT = "NATIVE_SKILL_LOAD";
const MAX_ROWS = 128;

/** HP-30: a fetched plugin's "<url> at <commit>", so the signed row names where its skills came from. */
const source = (governance: GovernedSkill["governance"]): { source?: string } => governance.source === undefined ? {} : { source: governance.source };

/** Loadable, yet kept from the model because its text was flagged (HP-20): only a person's `/name` loads it. */
const withheld = (skill: GovernedSkill): { withheldFromModel?: true } => skill.disableModelInvocation !== true && scanSkill(skill) !== null ? { withheldFromModel: true } : {};

export function skillDiscoveryRow(catalog: GovernedSkillCatalog, sessionId: string): Record<string, unknown> {
  return { schemaVersion: "2026-11-24", auditType: SKILL_DISCOVERY_AUDIT, sessionId,
    loadable: catalog.skills.slice(0, MAX_ROWS).map(skill => ({ name: skill.name, tier: skill.governance.tier, scope: skill.governance.scope,
      origin: skill.governance.origin, digest: skill.digest, treeSha256: skill.governance.treeSha256, sourcePath: skill.sourcePath,
      shadows: skill.governance.shadows, ...source(skill.governance), ...withheld(skill) })),
    held: catalog.held.slice(0, MAX_ROWS).map(held => ({ name: held.name, state: held.state, scope: held.governance.scope,
      treeSha256: held.governance.treeSha256, sourcePath: held.sourcePath, shadows: held.governance.shadows, ...source(held.governance) })),
    truncated: catalog.skills.length > MAX_ROWS || catalog.held.length > MAX_ROWS };
}

const SKILL_PERSON_LOAD_AUDIT = "NATIVE_SKILL_PERSON_LOAD";
/** A person's `/name` load: name, tier, source and digests (review M5), and the tools it closed. Never the text. */
export function skillLoadRow(skill: GovernedSkill, sessionId: string, nameAlone = false): Record<string, unknown> {
  const closedTools = toolsClosedWith(skill.disallowedTools ?? []);
  return { schemaVersion: "2026-11-24", auditType: SKILL_PERSON_LOAD_AUDIT, sessionId, skill: skill.name, tier: skill.governance.tier,
    scope: skill.governance.scope, origin: skill.governance.origin, digest: skill.digest, treeSha256: skill.governance.treeSha256, sourcePath: skill.sourcePath,
    ...(nameAlone && { nameAlone }), ...(closedTools.length === 0 ? {} : { closedTools }) };
}

export const SKILL_TOOLS_CLOSED_AUDIT = "NATIVE_SKILL_TOOLS_CLOSED";
/** What a chat takes along when it goes on from another one's words: the tools a skill closed there (src/session/sessionResume.ts). */
export function closedToolsRow(parentSessionId: string, sessionId: string, closedTools: readonly string[]): Record<string, unknown> {
  return { schemaVersion: "2026-12-23", auditType: SKILL_TOOLS_CLOSED_AUDIT, sessionId, parentSessionId, closedTools };
}

/** A person's start in a chat that has no tools of its own: a chat that goes on from this one can have some. */
export function recordSkillStart(skill: GovernedSkill, session: Pick<SessionService, "sessionId" | "recordProjectedEvidence">, nameAlone?: boolean): void {
  const row = skillLoadRow(skill, session.sessionId, nameAlone);
  session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: row });
}

type EventRow = { readonly event_type: string; readonly meta_json: string | null };
const printable = (value: unknown): string => typeof value === "string" ? value.replace(/[^\x20-\x7e]/g, "?").slice(0, 200) : "?";

function metas(events: readonly EventRow[], auditType: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const row of events) {
    if (row.event_type !== "audit" || row.meta_json === null || !row.meta_json.includes(auditType)) continue;
    try {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (meta.auditType === auditType) out.push(meta);
    } catch {
      out.push({ unreadable: true });
    }
  }
  return out;
}

export const SKILL_TOOLS_UNKNOWN = "AMC cannot tell which tools a skill closed in this chat. Start a new chat.";
/** The skill that a person started with a message: its name, and whether the person typed nothing after it. */
export interface StartedSkill { readonly name: string; readonly alone?: true }

/**
 * Which skill goes with which message of the person, by the id of the row. A start is written before the turn that carries
 * it. A row from inside a turn belongs to no message here: AMC cannot tell which one.
 */
export function skillsOfMessages(rows: readonly (EventRow & { readonly id: string })[]): ReadonlyMap<string, StartedSkill> {
  const found = new Map<string, StartedSkill>();
  let waiting: StartedSkill | undefined, now: StartedSkill | undefined, step: number | null | undefined;
  for (const row of rows) {
    if (row.event_type === "turn/start") { now = waiting; waiting = undefined; step = undefined; continue; }
    if (row.event_type !== "audit" && row.event_type !== "user/message") continue;
    const at = extractEnvelope(row.meta_json ?? "");
    if (row.event_type === "audit") {
      const load = at !== null && at.turn === null ? metas([row], SKILL_PERSON_LOAD_AUDIT)[0] : undefined;
      if (typeof load?.skill === "string") waiting = { name: printable(load.skill), ...(load.nameAlone === true && { alone: true as const }) };
    } else if (now !== undefined && at !== null && (step === undefined || step === at.step)) { step = at.step; found.set(row.id, now); }
  }
  return found;
}

const closedToolsSchema = z.array(z.string().min(1).max(256)).max(1_024);

/**
 * The tools that skills closed so far in one chat: by every start, a person's and the model's, and in the chat this one
 * goes on from. A skill's text stays in the conversation, so when the chat goes on in a new process, or in a new chat
 * with its words, its limits go on too. A row from before the names were written down closes nothing, as then. A row that
 * cannot be read is a refusal, never "none".
 */
export function toolsClosedEarlier(events: readonly EventRow[]): readonly string[] {
  const starts = metas(events, SKILL_LOAD_AUDIT).filter(meta => meta.decision !== "deny");
  const closed = [...starts, ...metas(events, SKILL_PERSON_LOAD_AUDIT), ...metas(events, SKILL_TOOLS_CLOSED_AUDIT)].flatMap(meta => {
    if (meta.unreadable !== true && meta.closedTools === undefined && meta.auditType !== SKILL_TOOLS_CLOSED_AUDIT) return [];
    const names = closedToolsSchema.safeParse(meta.closedTools);
    if (!names.success) throw new Error(SKILL_TOOLS_UNKNOWN);
    return names.data;
  });
  return [...new Set(closed)];
}

const closedLine = (meta: Record<string, unknown>): string =>
  Array.isArray(meta.closedTools) && meta.closedTools.length > 0 ? ` It closed for the rest of the chat: ${meta.closedTools.map(printable).join(", ")}.` : "";

/** Plain lines for `amc session show`: what discovery offered and held, then every skill the model loaded with its tier. */
export function describeSkillRows(events: readonly EventRow[]): string[] {
  const lines: string[] = [];
  for (const meta of metas(events, SKILL_DISCOVERY_AUDIT)) {
    if (meta.unreadable === true) { lines.push("A skill discovery row could not be read."); continue; }
    const loadable = Array.isArray(meta.loadable) ? meta.loadable as Record<string, unknown>[] : [];
    const held = Array.isArray(meta.held) ? meta.held as Record<string, unknown>[] : [];
    lines.push(`Skills offered: ${loadable.length === 0 ? "none" : loadable.map(one => `${printable(one.name)} (${printable(one.tier)}, ${printable(one.scope)}${one.withheldFromModel === true ? "; not to the model, the scan flagged its text" : ""})`).join(", ")}.`);
    if (held.length > 0) lines.push(`Skills not loaded: ${held.map(one => `${printable(one.name)} (${printable(one.state)})`).join(", ")}.`);
  }
  for (const meta of metas(events, SKILL_PERSON_LOAD_AUDIT)) {
    if (meta.unreadable === true) { lines.push("A skill load row could not be read."); continue; }
    lines.push(`Skill loaded by a person (/${printable(meta.skill)}): ${printable(meta.tier)}, ${printable(meta.scope)}; sha256 ${printable(meta.digest).slice(0, 16)}; ${printable(meta.sourcePath)}.${closedLine(meta)}`);
  }
  for (const meta of metas(events, SKILL_TOOLS_CLOSED_AUDIT)) lines.push(`This chat goes on from ${printable(meta.parentSessionId)}, where a skill closed tools.${closedLine(meta)}`);
  for (const meta of metas(events, "NATIVE_SKILL_CHANGED")) {
    if (meta.unreadable === true) { lines.push("A skill change row could not be read."); continue; }
    lines.push(`Skill changed during this session, marked for review and not loaded: ${printable(meta.skill)} (${printable(meta.sourcePath)}).`);
  }
  for (const meta of metas(events, "NATIVE_SKILL_MARK_FAILED")) lines.push(`A changed skill could not be marked, so no skill loaded for the rest of the session: ${printable(meta.reason)}.`);
  for (const meta of metas(events, "NATIVE_SKILL_CRASH_RECOVERY")) {
    const marked = Array.isArray(meta.marked) ? meta.marked.length : 0;
    lines.push(`Skills checked against session ${printable(meta.leftSessionId)}, which did not close: ${marked} marked for review.`);
  }
  if (metas(events, "NATIVE_SKILL_WALK_CAPPED").length > 0) lines.push("The search for skill folders stopped at its limit, so some folders were not watched.");
  for (const meta of metas(events, SKILL_LOAD_AUDIT)) {
    if (meta.unreadable === true) { lines.push("A skill load row could not be read."); continue; }
    if (meta.decision !== "allow") continue;
    const tier = meta.tier === undefined ? "tier not recorded (session from before HP-29)" : `${printable(meta.tier)}, ${printable(meta.scope)}`;
    if (meta.file !== undefined) { lines.push(`Skill file read by the model: ${printable(meta.skill)}, ${printable(meta.file)} (${tier}; sha256 ${printable(meta.fileSha256).slice(0, 16)}).`); continue; }
    lines.push(`Skill loaded by the model: ${printable(meta.skill)} (${tier}; sha256 ${printable(meta.skillDigest).slice(0, 16)}).${closedLine(meta)}`);
  }
  return lines;
}

/**
 * Where a written file lands in a skill: the skill's folder (or the command file), or null when it is under no skill
 * root. Decided on real paths (symbolic-link parents resolved, the nearest existing parent for a file not written yet)
 * and compared without regard to case, so `.Claude/Skills/x` on a case-insensitive disk is the `.claude/skills` root.
 * Comparing without case can only mark more, never less.
 */
export function skillOfWrite(target: string, roots: readonly { readonly root: string; readonly unit: "folder" | "file" }[]): string | null {
  const real = realSkillPath(target);
  for (const { root, unit } of roots) {
    const prefix = `${realSkillPath(root)}${sep}`;
    if (!real.toLowerCase().startsWith(prefix.toLowerCase()) || real.length === prefix.length) continue;
    if (unit === "file") return real;
    return real.slice(0, prefix.length) + real.slice(prefix.length).split(sep)[0]!;
  }
  return bySegments(real);
}

const SKILL_PARENTS = new Set([".amc", ".agents", ".claude", ".pi"]);
/**
 * The fallback, independent of which roots this session loads (an untrusted folder, a nested project, a session started
 * elsewhere): any `.amc`, `.agents`, `.claude` or `.pi` segment followed by `skills` (the next segment is the skill) or
 * `commands` (the file; `prompts` in a folder of pi), or a `.claude-plugin` segment (its parent is the plugin), compared
 * without case. pi's folder at home is `.pi/agent`.
 */
function bySegments(real: string): string | null {
  const parts = real.split(sep);
  for (let at = 0; at < parts.length - 1; at++) {
    const here = parts[at]!.toLowerCase(), next = parts[at + 1]!.toLowerCase();
    if (here === ".claude-plugin") return parts.slice(0, at).join(sep) || sep;
    if (!SKILL_PARENTS.has(here) && !(here === "agent" && parts[at - 1]?.toLowerCase() === ".pi")) continue;
    if (next === "skills" && at + 2 < parts.length) return parts.slice(0, at + 3).join(sep);
    if (next === commandFolderIn(parts.slice(0, at + 1).join(sep)) && at + 2 < parts.length) return real;
  }
  return null;
}

/**
 * HP-29: a native file tool (fs.write, fs.edit, apply_patch) that writes under a skill root marks that skill as
 * agent-authored before the write, so it needs a person's review in every later session. Other writers (the shell, MCP
 * tools) are caught by the session baseline, compared after every step and at close (src/agent/agentToolset.ts). A mark
 * that cannot be written refuses the write.
 */
export function markSkillWrites(inner: FileCheckpoint, roots: () => readonly { readonly root: string; readonly unit: "folder" | "file" }[]): FileCheckpoint {
  return (execution, rel, before, after) => {
    const skill = execution.effectiveMode === "SIMULATE" ? null : skillOfWrite(resolve(execution.workspace, rel), roots());
    if (skill !== null) markSkills([skill], { origin: "agent-authored", from: `${execution.name} call ${execution.callId}` });
    inner(execution, rel, before, after);
  };
}
