import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { markSkillWrites, skillDiscoveryRow, skillLoadRow } from "../skills/skillEvidence.js";
import { skillLoadTool, type TouchedFiles } from "../skills/skillLoadTool.js";
import { activeSkillGuard, openSkillSessionGuard, type SkillSessionGuard } from "../skills/skillSessionGuard.js";
import { governedSkillCatalog, type GovernedSkill } from "../skills/skillTiers.js";
import type { FileCheckpoint } from "../tools/builtin/fileCheckpoint.js";
import type { NativeReceiptRecorder } from "../tools/builtin/nativeToolBreadth/nativeReceipt.js";
import type { ToolDefinition } from "../tools/toolTypes.js";

/**
 * HP-29: the skill side of one native toolset (src/agent/agentToolset.ts): `skill.load`, the session's skill guard, the
 * file-tool write marks, and the evidence rows (baseline, what was offered, changes, a person's loads). Rows wait until
 * the session writer is bound and are written with the first model request, then after every step and at close.
 */
export interface ToolsetSkills {
  readonly tool: ToolDefinition;
  readonly guard: SkillSessionGuard;
  wrapCheckpoint(inner: FileCheckpoint): FileCheckpoint;
  /** Before each model request: compare the known roots, then write what is waiting. */
  afterStep(record: (row: Record<string, unknown>) => unknown): void;
  /** After delegates and background work have stopped: the full close check, then the rows. */
  close(record: (row: Record<string, unknown>) => unknown): void;
  recordSkillLoad(skill: GovernedSkill): void;
}

export interface ToolsetSkillsInit {
  readonly workspace: string;
  readonly sessionId: string;
  readonly skillRoots: readonly string[];
  readonly delegated: boolean;
  readonly record: NativeReceiptRecorder;
  readonly touched: TouchedFiles;
  readonly allow?: readonly string[];
  readonly events?: () => readonly { readonly meta_json: string | null }[];
}

export function composeToolsetSkills(init: ToolsetSkillsInit): ToolsetSkills {
  const catalog = governedSkillCatalog(init.skillRoots);
  // A delegated child uses its parent's guard (same process, same workspace), so the parent's session start counts.
  const borrowed = init.delegated ? activeSkillGuard(init.workspace) : undefined;
  const guard = borrowed ?? openSkillSessionGuard({ workspace: init.workspace, sessionId: init.sessionId,
    extraRoots: [...init.skillRoots, join(resolveAmcHome(), "skills")], ...(init.events === undefined ? {} : { events: init.events }) });
  // The baseline and what is offered are recorded when there is any skill: a session with none records nothing new.
  const any = guard.watchedCount() > 0 || catalog.skills.length + catalog.held.length > 0;
  const queue: Record<string, unknown>[] = borrowed !== undefined || !any ? [] : [guard.baselineRow(), skillDiscoveryRow(catalog, init.sessionId)];
  const flush = (record: (row: Record<string, unknown>) => unknown): void => {
    queue.push(...guard.takeRows());
    while (queue.length > 0) {
      // A writer not bound yet (or refusing) keeps the rows queued for the next pass; the receipt pass reports a refusal.
      try { record(queue[0]!); } catch { return; }
      queue.shift();
    }
  };
  return {
    tool: skillLoadTool({ roots: init.skillRoots, initial: catalog, record: init.record, touched: init.touched, guard,
      ...(init.allow === undefined ? {} : { allow: new Set(init.allow) }) }),
    guard,
    wrapCheckpoint: inner => markSkillWrites(inner, () => guard.watchedRoots()),
    afterStep: record => { guard.checkAll(false); flush(record); },
    close: record => { if (borrowed === undefined) guard.close(); else guard.checkAll(false); flush(record); },
    recordSkillLoad: skill => { queue.push(skillLoadRow(skill, init.sessionId)); }
  };
}
