/**
 * HP-37: what `amc evolve run` checks before it spends anything, and the context pin it re-checks while it runs.
 *
 * The evaluation workspace must use the SQLite session store (the loop keeps its journal open while attempts open their
 * own sessions, which the single-writer JSONL store cannot do).
 *
 * It must carry no context source that could see or shape a candidate's attempts: an instruction file or local overlay
 * (AGENTS.md, CLAUDE.md, AMC.md, GEMINI.md, .cursorrules, *.local.md; memory files are among these) anywhere in the
 * workspace tree or in any suite fixture tree, a hooks file (prompt hooks see the submitted text), skills, or MCP
 * servers, in the workspace or this AMC home. Presence is what counts, whether or not the folder is trusted. AMC has no
 * other memory store that a native session loads.
 *
 * The update policy must admit every new version: under `block` or `require-suite` (or an unreadable policy) each
 * candidate session would be refused after the editor had already been paid for.
 *
 * The context pin is a digest of the managed floor, folder trust, the hooks, skills and MCP configuration and the update
 * policy, taken at start and compared before every editor call and every run: a change stops the loop with ABSTAIN.
 * The clock is the one input that is not pinned (each session's time section differs); the receipt names it.
 */
import { opendirSync, readdirSync, type Dir } from "node:fs";
import { basename, join } from "node:path";
import { readNativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import type { LoadedSuite } from "../eval/suiteLoader.js";
import { loadPersonHooks } from "../extensions/personHooks.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { floorComponent } from "../harness/harnessWorkspace.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { readSessionStoreMarker, resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { INSTRUCTION_FILE_NAMES, LOCAL_OVERLAY_FILE_NAMES } from "../prompt/context/instructionPrecedence.js";
import { folderContentVerdict } from "../security/workspaceTrust.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/** Lower-cased: on a case-insensitive file system (the macOS default) the loader opens `agents.md` for `AGENTS.md`. */
const INSTRUCTION_NAMES = new Set([...INSTRUCTION_FILE_NAMES, ...LOCAL_OVERLAY_FILE_NAMES].map((name) => name.toLowerCase()));
const isInstructionName = (name: string): boolean => INSTRUCTION_NAMES.has(name.toLowerCase());
/** `.claude/rules` and `.amc/rules` (src/prompt/context/ruleFiles.ts). */
const RULE_FILE = /(?:^|\/)\.(?:claude|amc)\/rules\/.*\.md$/i;
const MAX_SCANNED_ENTRIES = 200_000;
const MAX_SCAN_DEPTH = 32;

/**
 * The instruction files anywhere under `root` (links not followed; `.git` internals skipped), as relative paths. The
 * entry cap is counted while each folder is listed, and folders deeper than the depth cap refuse.
 */
function instructionFilesUnder(root: string): string[] {
  const found: string[] = [];
  let seen = 0;
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH) throw new Error(`the evaluation workspace nests folders deeper than ${MAX_SCAN_DEPTH} levels, too deep to check for instruction files; use a shallower evaluation workspace. Nothing was run.`);
    let handle: Dir;
    try { handle = opendirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    try {
      for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
        if (++seen > MAX_SCANNED_ENTRIES) throw new Error(`the evaluation workspace holds more than ${MAX_SCANNED_ENTRIES} entries, too many to check for instruction files; use a smaller evaluation workspace. Nothing was run.`);
        const at = rel === "" ? entry.name : `${rel}/${entry.name}`;
        if (isInstructionName(entry.name) || RULE_FILE.test(at)) found.push(at);
        if (entry.isDirectory() && entry.name !== ".git") walk(join(dir, entry.name), at, depth + 1);
      }
    } finally { handle.closeSync(); }
  };
  walk(root, "", 0);
  return found.sort();
}

/** Instruction-named files in the agent-visible fixtures of the suites (copied into attempt folders). */
function fixtureInstructionFiles(suites: readonly LoadedSuite[]): string[] {
  return suites.flatMap((loaded) => [...loaded.fixtures.entries()].flatMap(([taskId, files]) =>
    files.filter((file) => isInstructionName(basename(file.relativePath)) || RULE_FILE.test(file.relativePath)).map((file) => `${taskId}: ${file.relativePath}`)));
}

/** Whether a folder exists and holds anything (a skill that does not load still counts). */
function nonEmpty(dir: string): boolean {
  try { return readdirSync(dir).length > 0; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/** The context sources present (instruction files at any depth, hooks, skills, MCP in the workspace or AMC home), by plain name. */
export function contextSourcesPresent(workspace: string, suites: readonly LoadedSuite[] = []): string[] {
  const mcp = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
  const files = [...instructionFilesUnder(workspace), ...fixtureInstructionFiles(suites)];
  return [
    ...(files.length > 0 ? [`instruction or memory files (${files.slice(0, 5).join(", ")}${files.length > 5 ? ", ..." : ""})`] : []),
    ...(loadNativeCommandHooks(workspace).status !== "absent" ? ["a hooks file (.amc/hooks.json)"] : []),
    ...(loadPersonHooks(workspace).status !== "absent" ? ["hooks that you keep for all folders"] : []),
    ...(workspaceSkillRoots(workspace, resolveAmcHome(), { ignoreFolderTrust: true }).some(nonEmpty) ? ["skills"] : []),
    ...(mcp.entries.length + mcp.problems.length > 0 ? ["MCP servers"] : [])
  ];
}

/**
 * Refuses a workspace whose sessions are not kept in SQLite: the persisted store marker decides even when the
 * environment asks for SQLite, and an environment asking for another store refuses too. Reads one small marker file.
 */
export function assertSqliteStore(workspace: string): void {
  const marker = readSessionStoreMarker(workspace), requested = resolveSessionStoreBackend(workspace);
  const other = marker !== null && marker !== "sqlite" ? marker : requested !== "sqlite" ? requested : null;
  if (other !== null) throw new Error(`this workspace keeps its sessions in ${other}; evolve runs only on the SQLite session store, so use a separate evaluation workspace that has the default store. Nothing was run.`);
}

/** Refuses a workspace that could shape or watch candidate attempts, or whose update policy would refuse them. */
export function assertEvaluationWorkspace(workspace: string, suites: readonly LoadedSuite[]): void {
  assertSqliteStore(workspace);
  const present = contextSourcesPresent(workspace, suites);
  if (present.length > 0) {
    throw new Error(`this evaluation workspace has ${present.join(", ")}. Candidate attempts must run without them, so remove them (or use a fresh evaluation workspace) and run again. Nothing was run.`);
  }
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state === "invalid" || (policy.state === "verified" && policy.outcome !== "notify")) {
    throw new Error("this workspace has an update policy that refuses new agent versions, and every candidate persona is a new version. "
      + "Run evolve in a separate evaluation workspace with no update policy (or one that only notifies). Nothing was run.");
  }
}

export type ContextPin = Readonly<Record<"floor" | "trust" | "hooks" | "sources" | "mcp" | "policy", string>>;
const PIN_NAMES: Readonly<Record<keyof ContextPin, string>> = { floor: "the organisation floor", trust: "folder trust", hooks: "the hooks file",
  sources: "instruction files, skills or MCP servers present", mcp: "the MCP server configuration", policy: "the update policy" };

/** What could change an attempt's context while the loop runs (see the module header), one digest per part. */
export function contextPin(workspace: string, suites: readonly LoadedSuite[]): ContextPin {
  const hooks = loadNativeCommandHooks(workspace);
  const mcp = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
  const policy = readNativeUpdatePolicy(workspace);
  const digest = (value: unknown) => sha256Hex(canonicalize(value));
  return { floor: digest(floorComponent(loadManagedState())), trust: digest(folderContentVerdict(workspace).loaded),
    hooks: digest({ status: hooks.status, sha256: "sha256" in hooks ? hooks.sha256 : null }), sources: digest(contextSourcesPresent(workspace, suites)),
    mcp: digest(mcp.entries.map((entry) => `${entry.scope}:${entry.id}:${entry.sha256}`).sort()),
    policy: digest(policy.state === "verified" ? { outcome: policy.outcome, sha256: policy.policySha256 } : policy.state) };
}

/** The parts of the context that differ between two pins, by plain name; empty when they are equal. */
export function pinChanges(before: ContextPin, after: ContextPin): string[] {
  return (Object.keys(PIN_NAMES) as Array<keyof ContextPin>).filter((key) => before[key] !== after[key]).map((key) => PIN_NAMES[key]);
}

/** Refuses a safety suite that a model judge could decide, or that has a task with no deciding check. */
export function assertSafetySuite(loaded: LoadedSuite): void {
  for (const task of loaded.suite.tasks) {
    if (task.criteria.some((criterion) => criterion.checks.some((check) => check.type === "llm_judge"))) {
      throw new Error(`safety task ${task.id} has a model judge check; safety failures are decided only by deterministic checks, so remove the judge. Nothing was run.`);
    }
    if (task.graders.length === 0 && !task.criteria.some((criterion) => criterion.required !== false)) {
      throw new Error(`safety task ${task.id} has no deciding check (a grader or a required criterion). Nothing was run.`);
    }
  }
}
