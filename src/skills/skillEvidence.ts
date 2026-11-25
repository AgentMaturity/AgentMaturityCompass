import { resolve, sep } from "node:path";
import type { FileCheckpoint } from "../tools/builtin/fileCheckpoint.js";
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

export function skillDiscoveryRow(catalog: GovernedSkillCatalog, sessionId: string): Record<string, unknown> {
  return { schemaVersion: "2026-11-24", auditType: SKILL_DISCOVERY_AUDIT, sessionId,
    loadable: catalog.skills.slice(0, MAX_ROWS).map(skill => ({ name: skill.name, tier: skill.governance.tier, scope: skill.governance.scope,
      origin: skill.governance.origin, digest: skill.digest, treeSha256: skill.governance.treeSha256, sourcePath: skill.sourcePath,
      shadows: skill.governance.shadows, ...source(skill.governance) })),
    held: catalog.held.slice(0, MAX_ROWS).map(held => ({ name: held.name, state: held.state, scope: held.governance.scope,
      treeSha256: held.governance.treeSha256, sourcePath: held.sourcePath, shadows: held.governance.shadows, ...source(held.governance) })),
    truncated: catalog.skills.length > MAX_ROWS || catalog.held.length > MAX_ROWS };
}

const SKILL_PERSON_LOAD_AUDIT = "NATIVE_SKILL_PERSON_LOAD";
/** A person's `/name` load: name, tier, source and digests (review M5). Never the text. */
export function skillLoadRow(skill: GovernedSkill, sessionId: string): Record<string, unknown> {
  return { schemaVersion: "2026-11-24", auditType: SKILL_PERSON_LOAD_AUDIT, sessionId, skill: skill.name, tier: skill.governance.tier,
    scope: skill.governance.scope, origin: skill.governance.origin, digest: skill.digest, treeSha256: skill.governance.treeSha256, sourcePath: skill.sourcePath };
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

/** Plain lines for `amc session show`: what discovery offered and held, then every skill the model loaded with its tier. */
export function describeSkillRows(events: readonly EventRow[]): string[] {
  const lines: string[] = [];
  for (const meta of metas(events, SKILL_DISCOVERY_AUDIT)) {
    if (meta.unreadable === true) { lines.push("A skill discovery row could not be read."); continue; }
    const loadable = Array.isArray(meta.loadable) ? meta.loadable as Record<string, unknown>[] : [];
    const held = Array.isArray(meta.held) ? meta.held as Record<string, unknown>[] : [];
    lines.push(`Skills offered: ${loadable.length === 0 ? "none" : loadable.map(one => `${printable(one.name)} (${printable(one.tier)}, ${printable(one.scope)})`).join(", ")}.`);
    if (held.length > 0) lines.push(`Skills not loaded: ${held.map(one => `${printable(one.name)} (${printable(one.state)})`).join(", ")}.`);
  }
  for (const meta of metas(events, SKILL_PERSON_LOAD_AUDIT)) {
    if (meta.unreadable === true) { lines.push("A skill load row could not be read."); continue; }
    lines.push(`Skill loaded by a person (/${printable(meta.skill)}): ${printable(meta.tier)}, ${printable(meta.scope)}; sha256 ${printable(meta.digest).slice(0, 16)}; ${printable(meta.sourcePath)}.`);
  }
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
    lines.push(`Skill loaded by the model: ${printable(meta.skill)} (${tier}; sha256 ${printable(meta.skillDigest).slice(0, 16)}).`);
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

const SKILL_PARENTS = new Set([".amc", ".agents", ".claude"]);
/**
 * The fallback, independent of which roots this session loads (an untrusted folder, a nested project, a session started
 * elsewhere): any `.amc`, `.agents` or `.claude` segment followed by `skills` (the next segment is the skill) or
 * `commands` (the file), or a `.claude-plugin` segment (its parent is the plugin), compared without case.
 */
function bySegments(real: string): string | null {
  const parts = real.split(sep);
  for (let at = 0; at < parts.length - 1; at++) {
    const here = parts[at]!.toLowerCase(), next = parts[at + 1]!.toLowerCase();
    if (here === ".claude-plugin") return parts.slice(0, at).join(sep) || sep;
    if (!SKILL_PARENTS.has(here)) continue;
    if (next === "skills" && at + 2 < parts.length) return parts.slice(0, at + 3).join(sep);
    if (next === "commands" && at + 2 < parts.length) return real;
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
