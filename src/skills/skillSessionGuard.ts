import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { workspaceScope } from "../keys/highWater.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { ensureContainedDir, readContainedOrNull, removeContained, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import type { Skill } from "./skillCatalog.js";
import { readyAsWritten } from "./readyTasks.js";
import { snapshotSkills, watchedDigest, type SkillSnapshot } from "./skillRootWalk.js";
import { markSkills, realSkillPath } from "./skillTrustStore.js";

/**
 * HP-29 review M1, M3, M4: the session's skill baseline, checked when a skill is used.
 *
 * At session start every watched skill (src/skills/skillRootWalk.ts) is recorded by real path and digest. Every load
 * path asks `check` at the moment of loading: a skill absent at start, or different now, is refused for the rest of the
 * session and marked for review at once (the mark is written before `check` returns, and an evidence row is queued). A
 * mark that cannot be written refuses every later load in the session. The same comparison runs after every step on the
 * known roots, and at close over a fresh walk.
 *
 * Crash window: the baseline is also written to `<AMC home>/state/skill-sessions/<workspace>/<session>.json` and removed
 * on a clean close. A session that opens later in the same workspace compares every leftover file of a process that is
 * gone, marks what differs, then removes it, before anything loads. A resumed session takes its first start's baseline
 * (from that file, or from its NATIVE_SKILL_BASELINE evidence row), never a fresh one.
 */
const DIR = "state/skill-sessions";
type Row = Record<string, unknown>;
type Entries = Readonly<Record<string, string>>;

export interface SkillGuardOptions {
  readonly workspace: string;
  readonly sessionId?: string;
  readonly credentialsHome?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Session evidence already written (a resume reads its first start's baseline from it). */
  readonly events?: () => readonly { readonly meta_json: string | null }[];
  /** False for a look-only guard (a CLI checking `/name` before it composes): it persists nothing. */
  readonly persist?: boolean;
  /** Roots the caller loads from beyond the walk and the home roots (for example `<credentials home>/skills`). */
  readonly extraRoots?: readonly string[];
  /** Watch only `extraRoots`: no walk, no home roots (a stand-alone skill.load with no session guard). */
  readonly rootsOnly?: boolean;
  /** A snapshot taken earlier (when the toolset was composed), used as the start unless a resumed start exists. */
  readonly start?: SkillSnapshot;
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
const entriesOf = (snapshot: SkillSnapshot): Record<string, string> => Object.fromEntries([...snapshot.skills].map(([path, one]) => [path, one.digest]));

function readBaselineFile(home: string, rel: string): { pid: number; sessionId: string; entries: Entries } | null {
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(home, rel, 4 * 1024 * 1024); } catch { return null; } // a link or special file is not a baseline
  if (bytes === null) return null;
  try { return parseCanonicalJson(bytes) as { pid: number; sessionId: string; entries: Entries }; } catch { return null; }
}

function baselineFromEvents(events: SkillGuardOptions["events"]): Entries | null {
  for (const row of events?.() ?? []) {
    if (row.meta_json === null || !row.meta_json.includes("NATIVE_SKILL_BASELINE")) continue;
    try { const meta = JSON.parse(row.meta_json) as Row; if (meta.auditType === "NATIVE_SKILL_BASELINE") return meta.entries as Entries; }
    catch { continue; } // an unreadable row cannot supply a baseline; the next one or a fresh baseline does
  }
  return null;
}

export class SkillSessionGuard {
  private readonly marked = new Set<string>();
  private readonly pending: Row[] = [];
  private broken: string | null = null;
  /** True once `close` ran: a delegated child composed under this guard then refuses every load. */
  closed = false;
  private roots: readonly string[];

  constructor(private readonly opts: SkillGuardOptions, private readonly baseline: Entries, start: SkillSnapshot, readonly resumed: boolean, rows: readonly Row[] = []) {
    this.roots = start.roots;
    this.pending.push(...rows);
    if (start.capped) this.pending.push({ schemaVersion: "2026-11-24", auditType: "NATIVE_SKILL_WALK_CAPPED", sessionId: opts.sessionId ?? null });
  }

  watchedCount(): number { return Object.keys(this.baseline).length; }
  /** Rows for the session evidence, taken once each (the writer may be bound only after composition). */
  takeRows(): Row[] { return this.pending.splice(0); }
  /** Put rows back that could not be written yet. */
  requeue(rows: readonly Row[]): void { this.pending.unshift(...rows); }
  /** The watched roots, for the file-tool write marks: a `commands` root (`prompts` in a folder of pi) marks the file, any other the skill folder. */
  watchedRoots(): { readonly root: string; readonly unit: "folder" | "file" }[] {
    return this.roots.map(root => ({ root, unit: /[\\/](?:commands|prompts)$/i.test(root) ? "file" as const : "folder" as const }));
  }
  baselineRow(): Row {
    return { schemaVersion: "2026-11-24", auditType: "NATIVE_SKILL_BASELINE", sessionId: this.opts.sessionId ?? null, resumed: this.resumed, entries: this.baseline };
  }

  /** Refuse every load from now on (a delegated child whose parent's guard is gone). */
  refuseAll(reason: string): void { this.broken = reason; }

  /** Null when this skill may load now; otherwise AMC's reason, and the skill is marked. */
  check(skill: Skill): string | null {
    if (this.broken !== null) return `no skill loads for the rest of this session: ${this.broken}`;
    const ready = readyAsWritten(skill);
    if (ready !== null) return ready ? null : `skill "${cleanLabel(skill.name)}" is not the one that comes with AMC, so it does not load`;
    const path = realSkillPath(skill.directory ?? skill.sourcePath), now = watchedDigest(skill);
    if (this.baseline[path] === now) return null;
    this.mark(path, skill.name, now, "check-at-use");
    return this.broken ?? `skill "${cleanLabel(skill.name)}" was written or changed during this session, so it does not load in this session; a person reviews it with: amc skills review ${cleanLabel(skill.name)}`;
  }

  /** Compare every watched skill with the baseline; `full` walks for new roots too (at close). */
  checkAll(full: boolean): void {
    const now = snapshotSkills(this.opts.workspace, { ...this.common(), ...(full ? {} : { roots: this.roots }) });
    if (full && now.capped) this.pending.push({ schemaVersion: "2026-11-24", auditType: "NATIVE_SKILL_WALK_CAPPED", sessionId: this.opts.sessionId ?? null });
    if (full) this.roots = now.roots;
    for (const [path, one] of now.skills) if (this.baseline[path] !== one.digest) this.mark(path, one.name, one.digest, full ? "close" : "step");
  }

  /** The close check (after delegates and background work stopped), then the crash file goes. */
  close(): void {
    this.closed = true;
    this.checkAll(true);
    if (active.get(workspaceScope(this.opts.workspace)) === this) active.delete(workspaceScope(this.opts.workspace));
    if (this.opts.persist !== false && this.opts.sessionId !== undefined && this.broken === null) removeContained(homeOf(this.opts), fileOf(this.opts));
  }

  private common(): ReturnType<typeof commonOf> { return commonOf(this.opts); }

  private mark(path: string, name: string, now: string, when: string): void {
    if (this.marked.has(path)) return;
    this.marked.add(path);
    try { markSkills([path], { origin: "agent-authored", from: `changed during session ${this.opts.sessionId ?? "(chat)"}` }, this.opts.env === undefined ? {} : { env: this.opts.env }); }
    catch (error) {
      this.broken = `a changed skill could not be marked for review (${error instanceof Error ? error.message : String(error)})`;
      this.pending.push({ schemaVersion: "2026-11-24", auditType: "NATIVE_SKILL_MARK_FAILED", sessionId: this.opts.sessionId ?? null, sourcePath: path, reason: this.broken });
      process.stderr.write(`AMC: ${this.broken}; no skill loads for the rest of this session.\n`);
      return;
    }
    this.pending.push({ schemaVersion: "2026-11-24", auditType: "NATIVE_SKILL_CHANGED", sessionId: this.opts.sessionId ?? null, skill: name,
      sourcePath: path, baselineSha256: this.baseline[path] ?? null, nowSha256: now, detectedAt: when });
  }
}

const commonOf = (opts: SkillGuardOptions): { credentialsHome?: string; env?: NodeJS.ProcessEnv; extraRoots?: readonly string[]; roots?: readonly string[] } => opts.rootsOnly === true ? { roots: opts.extraRoots ?? [] } : ({
  ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }), ...(opts.env === undefined ? {} : { env: opts.env }),
  ...(opts.extraRoots === undefined ? {} : { extraRoots: opts.extraRoots }) });
const homeOf = (opts: SkillGuardOptions): string => resolveAmcHome(opts.env === undefined ? {} : { env: opts.env });
const dirOf = (opts: SkillGuardOptions): string => `${DIR}/${workspaceScope(opts.workspace)}`;
const fileOf = (opts: SkillGuardOptions): string => `${dirOf(opts)}/${opts.sessionId!.replace(/[^A-Za-z0-9_-]/g, "_")}.json`;

/** Leftover baselines of processes that are gone: compare, mark what differs, remove. Returns the rows to record. */
function recoverLeftovers(opts: SkillGuardOptions, now: SkillSnapshot): Row[] {
  const home = homeOf(opts), rows: Row[] = [];
  let names: string[] = [];
  try { names = readdirSync(join(home, dirOf(opts))); } catch { return rows; } // no folder: nothing was left
  for (const name of names.filter(one => one.endsWith(".json"))) {
    const rel = `${dirOf(opts)}/${name}`, left = readBaselineFile(home, rel);
    if (left === null || left.sessionId === opts.sessionId || alive(left.pid)) continue;
    const changed = [...now.skills].filter(([path, one]) => left.entries[path] !== one.digest);
    if (changed.length > 0) markSkills(changed.map(([path]) => path), { origin: "agent-authored", from: `changed during session ${left.sessionId}, which did not close` }, opts.env === undefined ? {} : { env: opts.env });
    rows.push({ schemaVersion: "2026-11-24", auditType: "NATIVE_SKILL_CRASH_RECOVERY", leftSessionId: left.sessionId, marked: changed.map(([path, one]) => ({ skill: one.name, sourcePath: path })) });
    removeContained(home, rel);
  }
  return rows;
}

/**
 * The guard of the session already open on this workspace in this process: a delegated child (src/agent/subagentRunner.ts)
 * uses its parent's, so a skill the parent's session wrote is refused in the child too.
 */
const active = new Map<string, SkillSessionGuard>();
export function activeSkillGuard(workspace: string): SkillSessionGuard | undefined { return active.get(workspaceScope(workspace)); }

/** Open the guard for a session: recover leftovers, take or restore the baseline, write the crash file. */
export function openSkillSessionGuard(opts: SkillGuardOptions): SkillSessionGuard {
  const now = opts.start ?? snapshotSkills(opts.workspace, commonOf(opts));
  const recovered = opts.persist === false ? [] : recoverLeftovers(opts, now);
  const own = opts.sessionId === undefined ? null : readBaselineFile(homeOf(opts), fileOf(opts));
  const earlier = own?.entries ?? baselineFromEvents(opts.events);
  const guard = new SkillSessionGuard(opts, earlier ?? entriesOf(now), now, earlier !== null, recovered);
  if (opts.persist !== false && opts.sessionId !== undefined && own === null) {
    mkdirSync(homeOf(opts), { recursive: true, mode: 0o700 });
    ensureContainedDir(homeOf(opts), dirOf(opts));
    writeContained(homeOf(opts), fileOf(opts), canonicalize({ type: "amc.skill-session-baseline", version: 1, pid: process.pid, sessionId: opts.sessionId, entries: earlier ?? entriesOf(now) }), 0o600);
  }
  if (earlier !== null) guard.checkAll(false);
  if (opts.persist !== false && !active.has(workspaceScope(opts.workspace))) active.set(workspaceScope(opts.workspace), guard);
  return guard;
}

/**
 * A guard that refuses every load (a delegated child with no open parent guard). It still has the normal roots and the
 * start taken when the child was composed, so its step and close checks mark and record what the child wrote.
 */
export function refusingSkillGuard(opts: SkillGuardOptions & { readonly start: SkillSnapshot }, reason: string): SkillSessionGuard {
  const guard = new SkillSessionGuard({ ...opts, persist: false }, entriesOf(opts.start), opts.start, false);
  guard.refuseAll(reason);
  return guard;
}
