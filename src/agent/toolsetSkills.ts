import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { markSkillWrites, skillDiscoveryRow, skillLoadRow } from "../skills/skillEvidence.js";
import type { Skill } from "../skills/skillCatalog.js";
import { skillLoadTool, type TouchedFiles } from "../skills/skillLoadTool.js";
import { activeSkillGuard, openSkillSessionGuard, refusingSkillGuard, type SkillSessionGuard } from "../skills/skillSessionGuard.js";
import { snapshotSkills } from "../skills/skillRootWalk.js";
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
  /** A person's `/name`. Its row waits for the writer like the others. */
  recordSkillLoad(skill: GovernedSkill, nameAlone?: boolean): void;
  /** Write the waiting rows now, before the prompt that carries a skill's text; throws when one cannot be written. */
  writeWaiting(record: (row: Record<string, unknown>) => unknown): void;
  /** HP-35: the skills this toolset offers (its catalog, narrowed by `allow`), for the harness record. */
  offered(): readonly GovernedSkill[];
}

export interface ToolsetSkillsInit {
  readonly workspace: string;
  /** Read when the guard opens (the CLI binds its session after composing, so not before). */
  readonly sessionId: () => string;
  readonly skillRoots: readonly string[];
  readonly delegated: boolean;
  readonly record: NativeReceiptRecorder;
  readonly touched: TouchedFiles;
  readonly allow?: readonly string[];
  /** Close a skill's `disallowed-tools` in this toolset's registry. Absent, the model can start no skill that closes tools. */
  readonly narrow?: (skill: Skill) => string | undefined;
  readonly events?: () => readonly { readonly meta_json: string | null }[];
}

/**
 * The guard opens at the session's first model request (or its first skill load or write, if earlier): that is when
 * the session exists and its writer is bound, and before the model has seen or done anything.
 */
export function composeToolsetSkills(init: ToolsetSkillsInit): ToolsetSkills {
  const catalog = governedSkillCatalog(init.skillRoots);
  let opened: { guard: SkillSessionGuard; borrowed: boolean } | null = null;
  const extraRoots = [...init.skillRoots, join(resolveAmcHome(), "skills")];
  // A delegated child is bound to its parent's guard, captured once here; it never takes its own start. If no parent guard
  // was open at composition, or it has closed by the time the child opens, every skill load in the child is refused.
  const parent = init.delegated ? activeSkillGuard(init.workspace) ?? null : undefined;
  // The start is taken now, when the toolset is composed; the guard (crash file, resumed start) opens with the session.
  // A delegated child takes one too: if its parent is gone it still watches (and marks) what it writes, refusing loads.
  const start = snapshotSkills(init.workspace, { extraRoots });
  // Rows are built when written: the session id is known only once the writer is bound.
  type Pending = Record<string, unknown> | (() => Record<string, unknown>);
  const queue: Pending[] = [];
  const startedByPerson = new Set<string>();
  const open = (): { guard: SkillSessionGuard; borrowed: boolean } => {
    if (opened !== null) return opened;
    if (parent === null || parent?.closed === true) {
      // Not borrowed: its own full close check marks and records what the orphaned child wrote.
      opened = { guard: refusingSkillGuard({ workspace: init.workspace, sessionId: init.sessionId(), extraRoots, start }, "this delegated session has no open parent session to take its skill start from"), borrowed: false };
      return opened;
    }
    const events = init.events;
    const guard = parent ?? openSkillSessionGuard({ workspace: init.workspace, sessionId: init.sessionId(),
      extraRoots, ...(start === undefined ? {} : { start }), ...(events === undefined ? {} : { events: () => {
        // Evidence that cannot be read yet supplies no baseline; the session's crash file, or a fresh one, then does.
        try { return events(); } catch { return []; }
      } }) });
    opened = { guard, borrowed: parent !== undefined };
    // The baseline and what is offered are recorded when there is any skill: a session with none records nothing new.
    if (parent === undefined && (guard.watchedCount() > 0 || catalog.skills.length + catalog.held.length > 0)) queue.unshift(guard.baselineRow(), skillDiscoveryRow(catalog, init.sessionId()));
    return opened;
  };
  const write = (record: (row: Record<string, unknown>) => unknown): void => {
    while (queue.length > 0) {
      const head = queue[0]!;
      record(typeof head === "function" ? head() : head);
      queue.shift();
    }
  };
  const flush = (record: (row: Record<string, unknown>) => unknown): void => {
    queue.push(...open().guard.takeRows());
    // A writer not bound yet (or refusing) keeps the rows queued for the next pass; the receipt pass reports a refusal.
    try { write(record); } catch { return; }
  };
  return {
    tool: skillLoadTool({ roots: init.skillRoots, initial: catalog, record: init.record, touched: init.touched, guard: () => open().guard, startedByPerson: name => startedByPerson.has(name), ...(init.narrow === undefined ? {} : { narrow: init.narrow }),
      ...(init.allow === undefined ? {} : { allow: new Set(init.allow) }) }),
    get guard() { return open().guard; },
    wrapCheckpoint: inner => markSkillWrites(inner, () => open().guard.watchedRoots()),
    afterStep: record => { open().guard.checkAll(false); flush(record); },
    close: record => {
      if (opened === null) return; // no request was ever made: nothing was offered or loaded
      if (opened.borrowed) opened.guard.checkAll(false); else opened.guard.close();
      flush(record);
    },
    recordSkillLoad: (skill, nameAlone) => { startedByPerson.add(skill.name); queue.push(() => skillLoadRow(skill, init.sessionId(), nameAlone)); },
    writeWaiting: record => { queue.push(...open().guard.takeRows()); write(record); },
    offered: () => init.allow === undefined ? catalog.skills : catalog.skills.filter(skill => init.allow!.includes(skill.name))
  };
}
