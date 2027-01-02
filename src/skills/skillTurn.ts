import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveSkillCommand, type Skill } from "./skillCatalog.js";
import { governedSkillCatalog, stillAsDecided, type GovernedSkill } from "./skillTiers.js";
import { openSkillSessionGuard, type SkillSessionGuard } from "./skillSessionGuard.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { nobodyIsHere } from "../vault/nobodyHere.js";
import { scanSkill, skillContextPlugin } from "./skillPrompt.js";
import { describeUntrustedFindings } from "../shield/injection/untrustedTextScan.js";
import { admitFolderContent, FOLDER_NOT_TRUSTED_WORDS } from "../security/workspaceTrust.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { renderSkillBody, SkillArgumentError } from "./skillArguments.js";
import type { ContextPlugin } from "../prompt/context/contextTypes.js";
import { strangeTools } from "./claudeToolNames.js";
import { toolsClosedWith } from "../agent/nativeToolCapabilities.js";
import { RUN_CODE_TOOL } from "../tools/toolPipeline.js";

/**
 * Turn a `/name` into a composed turn (plan P6.2).
 *
 * WHY THIS RUNS BEFORE THE TURN IS COMPOSED. `runComposedTurn` assembles the
 * system prompt once at the top and records it as a signed `system/prompt` row.
 * A skill discovered after that would not be in the prompt the row commits to,
 * so the log would name one prompt and the model would have read another.
 * Resolution therefore happens on the way IN, and its output is a plugin the
 * composition already knows how to take.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: run anything. A skill is text. The catalog
 * reads files and the resolver matches a name; nothing here executes, spawns or
 * fetches, which is what keeps a `SKILL.md` shipped in a cloned repository a
 * prompt-injection question rather than a code-execution one. The injection half
 * is answered in ./skillPrompt.ts by entering as a literal, attributed context.
 */

/** Canonicalize only caller-selected anchors; discovered skill paths must still refuse symlinks. */
function skillAnchor(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(path);
    throw new Error("Skill root discovery is incomplete: a selected workspace or home anchor could not be resolved.");
  }
}

/** `<home>/skills`, spelled as `workspaceSkillRoots` returns it. */
export const homeSkillRoot = (amcHome: string): string => join(skillAnchor(amcHome), "skills");

/**
 * Where skills are looked for, in ascending precedence. A caller that names no home gets AMC's own, so a skill a person
 * accepted there works in every run (terminal, browser, editor, SDK). An empty home means none: only for listing what the
 * folder itself brings.
 */
export function workspaceSkillRoots(workspace: string, amcHome: string = resolveAmcHome(), opts: { readonly ignoreFolderTrust?: boolean } = {}): string[] {
  const roots: string[] = amcHome.length === 0 ? [] : [homeSkillRoot(amcHome)];
  // HP-19: a folder this machine has not trusted contributes no skills or commands; the person's own home ones still load.
  // `ignoreFolderTrust` is only for listing what trusting the folder would load (src/security/folderTrustPrompt.ts).
  if (opts.ignoreFolderTrust !== true && !admitFolderContent(resolve(workspace)).loaded) return roots;
  const cwd = skillAnchor(workspace), chain = [cwd];
  let repositoryFound = false, boundaryComplete = false;
  // Never search indefinitely or read ambient skills above the nearest Git root.
  // Without a repository marker, only the explicit workspace is a skill scope.
  for (let cursor = cwd, depth = 0; depth < 64; depth++) {
    try { lstatSync(join(cursor, ".git")); repositoryFound = true; boundaryComplete = true; break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("Skill root discovery is incomplete: a repository boundary could not be examined.");
    }
    const parent = dirname(cursor);
    if (parent === cursor) { boundaryComplete = true; break; }
    chain.push(parent); cursor = parent;
  }
  if (!boundaryComplete) throw new Error("Skill root discovery is incomplete: the 64-directory ancestor traversal limit was reached.");
  for (const directory of repositoryFound ? chain.reverse() : [cwd]) {
    roots.push(join(directory, ".agents", "skills"), join(directory, ".amc", "skills"));
  }
  return roots;
}

export interface PrepareSkillTurnInit {
  readonly workspace: string;
  readonly prompt: string;
  readonly amcHome?: string;
  /**
   * HP-20: set only by the CLI, where a person typed the line at a terminal (HP-49 is the known limit of that). A skill
   * AMC's scan flagged loads only then; the SDK, ACP, Studio, wire and trial paths are refused.
   */
  readonly acceptedBy?: "cli";
  /** HP-29: the session's skill guard; a skill absent at its start or changed since does not load (checked at use). */
  readonly guard?: SkillSessionGuard;
}

export type PreparedSkillTurn =
  | {
      readonly ok: true;
      /** What the model should be asked. Never empty. */
      readonly prompt: string;
      /** Empty unless a skill loaded. Hand straight to `promptProfile.contextPlugins`. */
      readonly contextPlugins: readonly ContextPlugin[];
      readonly loaded?: Skill;
      /** The person typed the name and nothing after it, so `prompt` holds the description of the skill. */
      readonly nameAlone?: true;
      /** `disallowed-tools` of the loaded skill: names the turn's toolset must not offer. Empty when none. */
      readonly disallowedTools: readonly string[];
    }
  /** `unknown`: no skill has this name here. `untrusted`: the folder may have it, and nobody trusted the folder yet. */
  | { readonly ok: false; readonly reason: string; readonly unknown?: { readonly name: string; readonly known: readonly string[]; readonly untrusted?: true } };

/**
 * Narrow a turn's registry by the loaded skill's `disallowed-tools` (SH-EXT-05), whoever starts it: a person with `/name`,
 * or the model with `skill.load` (its `narrow`). A name that this run has no tool for is closed already when AMC knows
 * it (`bash` in a folder without a shell). One that nobody knows is an ERROR, not a no-op: it is a typing mistake, and a
 * restriction that silently restricts nothing is worse than none. One that an earlier start of a skill closed is registered still, so
 * a skill can be started twice. `allowed-tools` is never applied; workspace text cannot widen a signed policy.
 *
 * The ways around them are withheld with them (S8, `toolsClosedWith`): a delegated child composes its own toolset without
 * the skill, so `delegate` or `workflow` would hand the model the denied tool back. They are denied BY NAME,
 * unconditionally: the run path applies this before the kernel defines `delegate` (`--delegate`'s grant comes at
 * composition), and a restriction narrows by name, so a tool defined later is covered too. ponytail: an inherited deny
 * set in subagentRunner (D23) lifts this for AMC's own helpers.
 *
 * Never throws: `run_code` (the Code Mode transport, which `restrict()` refuses to name) and any other restriction
 * failure become a refusal string, so every caller's close-the-toolset path runs.
 */
export function applySkillToolRestriction(registry: { defines(name: string, scope?: string): boolean; restrict(restriction: { readonly deny?: ReadonlySet<string> }): unknown },
  turn: PreparedSkillTurn, agentId: string): string | undefined {
  if (!turn.ok || turn.disallowedTools.length === 0) return undefined;
  const skill = `skill "${turn.loaded?.name}"`;
  if (turn.disallowedTools.includes(RUN_CODE_TOOL)) return `${skill} disallows ${RUN_CODE_TOOL}, the Code Mode transport, which cannot be restricted by name; list the tools it dispatches instead`;
  const unknown = strangeTools(turn.disallowedTools).filter(name => !registry.defines(name, agentId));
  if (unknown.length > 0) return `${skill} disallows tools that are not registered for this run: ${unknown.join(", ")}; fix the frontmatter or run without the skill`;
  try { registry.restrict({ deny: new Set(toolsClosedWith(turn.disallowedTools)) }); }
  catch (error) { return `${skill}: its disallowed-tools could not be applied (${error instanceof Error ? error.message : "restriction refused"})`; }
  return undefined;
}

/**
 * Read a user's line, loading a skill when it names one.
 *
 * An unknown name STOPS the turn rather than passing through. A user who typed
 * `/lnit` meant a skill; running anyway spends a request on an
 * instruction-shaped string nobody resolved, and the likeliest outcome is a
 * model apologising for a command it never had.
 *
 * A MALFORMED skill is reported as malformed, not as unknown. The worst version
 * of this failure is an operator who wrote a skill, typed its name, and was told
 * it does not exist.
 */
export function prepareSkillTurn(init: PrepareSkillTurnInit): PreparedSkillTurn {
  let roots: string[];
  try { roots = workspaceSkillRoots(init.workspace, init.amcHome); }
  catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Skill root discovery is incomplete." }; }
  const catalog = governedSkillCatalog(roots);
  const resolved = resolveSkillCommand(catalog, init.prompt);

  if (resolved.kind === "message") {
    return { ok: true, prompt: init.prompt, contextPlugins: [], disallowedTools: [] };
  }

  if (resolved.kind === "unknown-skill") {
    // HP-29: a held skill is named to the person with AMC's reason only, never its description or body.
    const held = catalog.held.find((one) => one.name === resolved.name);
    if (held) return { ok: false, reason: `skill "${cleanLabel(held.name)}" is not loaded: ${held.reason}` };
    const broken = catalog.problems.find((one) => one.name === resolved.name);
    if (broken) {
      return {
        ok: false,
        reason: `skill "${resolved.name}" could not be loaded: ${broken.reason} (${broken.sourcePath})`
      };
    }
    if (!admitFolderContent(resolve(init.workspace)).loaded) return { ok: false, unknown: { name: resolved.name, known: resolved.known, untrusted: true }, reason: `no skill named "${resolved.name}" was loaded. ${FOLDER_NOT_TRUSTED_WORDS}` };
    const discovery = catalog.problems.find((one) => one.name.startsWith("*"));
    if (discovery) return { ok: false, reason: `skill discovery is incomplete: ${discovery.reason} (${discovery.sourcePath})` };
    return {
      ok: false,
      unknown: { name: resolved.name, known: resolved.known },
      reason: resolved.known.length === 0
        ? `no skills are installed, so "/${resolved.name}" names nothing`
        : `no skill named "${resolved.name}"; this workspace has: ${resolved.known.join(", ")}`
    };
  }

  const changed = init.guard?.check(resolved.skill) ?? null;
  if (changed !== null) return { ok: false, reason: changed };
  if (!stillAsDecided(resolved.skill as GovernedSkill)) return { ok: false, reason: `skill "${cleanLabel(resolved.skill.name)}" changed while it was being loaded, so it was not loaded; try again` };
  const flagged = scanSkill(resolved.skill);
  const acceptedBy = nobodyIsHere(init.workspace) ? undefined : init.acceptedBy;
  if (flagged !== null && acceptedBy === undefined) {
    return { ok: false, reason: `skill "${resolved.skill.name}" is withheld: AMC's scan found ${describeUntrustedFindings(flagged.findings)}. Only a person at the terminal can load it, with amc agent-loop run or chat.` };
  }
  if (resolved.skill.userInvocable === false) {
    return { ok: false, reason: `skill "${resolved.skill.name}" is model-invoked only (user-invocable: false); the model loads it through skill.load` };
  }
  let rendering: ReturnType<typeof renderSkillBody>;
  try {
    rendering = renderSkillBody(resolved.skill.body, { rest: resolved.rest, workspace: init.workspace, file: resolved.skill,
      ...(resolved.skill.argumentNames === undefined ? {} : { argumentNames: resolved.skill.argumentNames }),
      ...(resolved.skill.directory === undefined ? {} : { skillDirectory: resolved.skill.directory }) });
  } catch (error) {
    if (error instanceof SkillArgumentError) return { ok: false, reason: `skill "${resolved.skill.name}": ${error.message}` };
    throw error;
  }
  return {
    ok: true,
    // A bare `/name` still needs something for the model to act on: the skill's
    // instructions are loaded, but an empty user turn hands it a loaded skill
    // and no request. The description is the skill's own one-line statement of
    // what it does, which is the closest thing to what the user meant.
    // A flagged skill's description is not sent as the person's words (review M4): a fixed AMC sentence is.
    prompt: resolved.rest.length > 0 ? resolved.rest : flagged === null ? resolved.skill.description : `Run the skill ${resolved.skill.name}.`,
    contextPlugins: [skillContextPlugin(resolved.skill, rendering, flagged === null ? undefined : acceptedBy)],
    loaded: resolved.skill, ...(resolved.rest.length === 0 && { nameAlone: true as const }),
    disallowedTools: resolved.skill.disallowedTools ?? []
  };
}

/**
 * HP-29 review M1: a `/name` resolved before the session's id is known (the CLI resolves `--continue` later) is checked
 * again once it is: against the resumed session's first-start baseline. A new session needs no check (it starts now).
 */
export function admitLoadedSkill(workspace: string, sessionId: string | undefined, turn: PreparedSkillTurn): string | undefined {
  if (!turn.ok || turn.loaded === undefined || sessionId === undefined) return undefined;
  const guard = openSkillSessionGuard({ workspace, sessionId, persist: false, events: () => {
    // A session that cannot be read supplies no baseline; the session's crash file, or a fresh baseline, then does.
    try { return readNativeSessionEvents(workspace, sessionId); } catch { return []; }
  } });
  return guard.check(turn.loaded) ?? undefined;
}
