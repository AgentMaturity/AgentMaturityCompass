import { readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { finishCatalog, skillCatalogSteps, overlaySkillCatalogs, type Skill, type SkillCatalog } from "./skillCatalog.js";
import { scanSkill } from "./skillPrompt.js";
import { stateRootHome } from "../utils/machineStateRoots.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { inspectSkillTree, skillTreeDigest, TREE_CHANGED, type SkillFolderFile } from "./skillTree.js";
import { verifySkillSignature, type SignatureVerdict } from "./skillSignature.js";
import { readSkillTrust, realSkillPath, reviewKey, type SkillTrustOptions, type SkillTrustStore } from "./skillTrustStore.js";
import { scanSkillFiles, type SkillTreeScan } from "./skillTreeScan.js";
import { isReadyPlace, readyAsWritten, readyTasks } from "./readyTasks.js";
import { isPluginOff, onlyWhenAsked, readSkillSwitches, type OnlyWhenAsked, type SkillSwitches } from "./skillSwitches.js";
import { pluginSkillLayers } from "./claudePlugins.js";

/**
 * HP-29: skill discovery with tiers, quarantine and provenance, on top of the existing catalog.
 *
 * WHERE SKILLS COME FROM, lowest precedence first (a later layer wins a name clash, and the loser is named). The tasks
 * that come with AMC (./readyTasks.ts) are the lowest of all. In 2, 3, 4 and 6 the `commands` beside the skills (`prompts`
 * in a folder of pi) are read too, apart and before them, so a skill wins over a command of its name and a link among
 * the commands costs no skill.
 *   1. `~/.agents/skills` (the home folder that Codex, Cursor, Gemini CLI and others share),
 *   2. `~/.pi/agent/skills` (pi's home skills),
 *   3. `~/.amc/skills` (where a person puts one of their own for all folders),
 *   4. `~/.claude/skills` (Claude Code's home skills; `AMC_CLAUDE_HOME` moves the `.claude` folder),
 *   5. the skills and commands of plugins a person added (`amc skills add-plugin`) and did not switch off, named `<plugin>:<skill>`,
 *   6. each project `.pi/skills`, then `.claude/skills`, beside an `.amc/skills` the caller already admitted (so only in a trusted folder),
 *   7. the roots `workspaceSkillRoots` returns: AMC's own home first, then the folder's.
 * Newly read roots sit below AMC's own, so they can never shadow a skill that loads today. Each new layer, and AMC's home,
 * is read as its own catalog with its own limits, so a large, broken or symbolic-link root there cannot empty the
 * folder's own catalog.
 *
 * WHO LOADS. A skill's tier is `signed` (its SKILL.sig.json verifies against a key in the machine's trust list),
 * `reviewed` (a person accepted this exact tree digest at this path on this machine) or `unreviewed`; `builtin`
 * comes with AMC and needs no review. A skill from the folder's own AMC roots with no mark loads as before HP-29, unless the
 * organisation floor sets `extensions.unreviewedSkills: false` (then only signed skills load). Every other skill (AMC's
 * home, a new root, or a mark: agent-authored, imported, from a plugin) loads only when signed or reviewed; with a scan
 * finding it is quarantined until a person reviews it, even when signed. AMC's home is held this way because every run
 * reads it, in any folder, and `~/.agents` also when the person's home folder is itself the trusted project. A skill that
 * appeared or changed since the session's baseline never loads
 * in that session and is marked for review. Held skills are returned apart, with no text, so nothing about them can
 * reach the model.
 */
type SkillTier = "builtin" | "signed" | "reviewed" | "unreviewed";
type SkillScope = "amc" | "agents-home" | "pi-home" | "amc-dot-home" | "claude-home" | "pi-project" | "claude-project" | "plugin";
type HeldState = "unreviewed" | "quarantined" | "rejected" | "changed-this-session" | "floor" | "unreadable";
interface SkillGovernance {
  readonly tier: SkillTier;
  readonly scope: SkillScope;
  readonly treeSha256: string | null;
  readonly origin: "agent-authored" | "imported" | "plugin" | null;
  /** Source paths of skills of the same name this one shadows. */
  readonly shadows: readonly string[];
  /** A person accepted exactly this version. A signature says who made a skill, never that somebody here read it. */
  readonly accepted?: true;
  /** HP-30: for a plugin fetched with `--git`, "<url> at <commit>". */
  readonly source?: string;
  /** What keeps the model from starting it by itself: its own file, or a switch of a person (./skillSwitches.ts). */
  readonly onlyWhenAsked?: OnlyWhenAsked;
}
export interface GovernedSkill extends Skill { readonly governance: SkillGovernance }
export interface HeldSkill {
  readonly name: string;
  readonly kind: Skill["kind"] | "unknown";
  readonly sourcePath: string;
  readonly state: HeldState;
  /** AMC's words: why it does not load and what a person can do. Never the skill's own text. */
  readonly reason: string;
  readonly governance: SkillGovernance;
  /** The skill itself, for `amc skills review` only; absent when it could not be read. Never handed to a model path. */
  readonly skill?: Skill;
}
export interface GovernedSkillCatalog extends SkillCatalog {
  readonly skills: readonly GovernedSkill[];
  readonly held: readonly HeldSkill[];
}
export interface GovernOptions extends SkillTrustOptions {
  /** The `.claude` folder whose `skills` are read; default `$AMC_CLAUDE_HOME`, else `~/.claude`. */
  readonly claudeHome?: string;
}

interface Layer { readonly root: string; readonly scope: SkillScope; readonly namespace?: string; readonly source?: string; readonly commands?: "only" }

export function defaultClaudeHome(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.AMC_CLAUDE_HOME?.trim();
  return set !== undefined && set.length > 0 ? set : join(homedir(), ".claude");
}

/** `~/.agents/<inner>`: the home folder by its real path, the rest as it is, so a link there is still refused. */
export const sharedAgentsFolder = (inner: "skills" | "commands"): string => join(realSkillPath(stateRootHome()), ".agents", inner);

/** The home folders of pi and of AMC's own dot folder, spelled the same way. */
export const dotFolders = (): { readonly pi: string; readonly amc: string } => {
  const home = realSkillPath(stateRootHome());
  return { pi: join(home, ".pi", "agent", "skills"), amc: join(home, ".amc", "skills") };
};
/** Their commands are read apart from their skills. */
const APART: readonly SkillScope[] = ["pi-home", "amc-dot-home", "claude-home", "pi-project", "claude-project"];

/** The new layers for these AMC roots. An empty root list (a schema listing) reads nothing at all. */
export function newLayers(roots: readonly string[], store: SkillTrustStore | "corrupt", opts: GovernOptions): Layer[] {
  if (roots.length === 0) return [];
  const projects = roots.filter(root => basename(root) === "skills" && basename(dirname(root)) === ".amc").flatMap(root => [
    { root: join(dirname(dirname(root)), ".pi", "skills"), scope: "pi-project" as const }, { root: join(dirname(dirname(root)), ".claude", "skills"), scope: "claude-project" as const }]);
  const switches = readSkillSwitches(opts);
  const plugins = store === "corrupt" ? [] : pluginSkillLayers(store.plugins.filter(one => !isPluginOff(switches, one.name))).map(layer => ({ ...layer, scope: "plugin" as const }));
  // Already among the roots when the person works in the home folder itself.
  const own = dotFolders();
  const shared = ([[sharedAgentsFolder("skills"), "agents-home"], [own.pi, "pi-home"], [own.amc, "amc-dot-home"]] as const).filter(([root]) => !roots.includes(root)).map(([root, scope]) => ({ root, scope }));
  return [...shared, { root: join(opts.claudeHome ?? defaultClaudeHome(opts.env), "skills"), scope: "claude-home" }, ...plugins, ...projects];
}

export interface SkillInspection {
  readonly scan: SkillTreeScan | null;
  readonly instructions: ReturnType<typeof scanSkill>;
  readonly files: readonly SkillFolderFile[];
}

/** Studio shares the scan with the card. Only a named reading needs the files after the scan. */
export interface SkillReading {
  readonly name?: string;
  readonly read: NonNullable<Parameters<typeof skillTreeDigest>[2]>;
  readonly inspect: (skill: Skill, inspection: SkillInspection) => void;
}

interface Context {
  readonly reading?: SkillReading;
  readonly store: SkillTrustStore | "corrupt";
  readonly switches: SkillSwitches | "corrupt";
  readonly floorAllowsUnreviewed: boolean;
  readonly personal: readonly PersonalFolder[];
}

/** Where a skill stands, by its real path: its folder, or its command file. A ready task has no place on the disk. */
export const placeOfSkill = (skill: { readonly directory?: string; readonly sourcePath: string }): string =>
  isReadyPlace(skill.sourcePath) ? skill.sourcePath : realSkillPath(skill.directory ?? skill.sourcePath);

/** One of the person's own skill or command folders, by real path and ending in a separator. Nothing in it loads before a person accepted it. */
interface PersonalFolder { readonly folder: string; readonly scope: "amc" | "agents-home" }

function personalFolders(opts: GovernOptions): PersonalFolder[] {
  const home = opts.amcHome ?? resolveAmcHome({ env: opts.env });
  return (["skills", "commands"] as const).flatMap(inner => [
    { folder: realSkillPath(join(home, inner)) + sep, scope: "amc" as const },
    { folder: realSkillPath(sharedAgentsFolder(inner)) + sep, scope: "agents-home" as const }]);
}

const SCOPE_WORDS: Readonly<Record<SkillScope, string>> = {
  amc: "AMC's skill folders", "agents-home": "~/.agents/skills", "pi-home": "~/.pi/agent/skills", "amc-dot-home": "~/.amc/skills", "claude-home": "~/.claude/skills",
  "pi-project": "this project's .pi/skills", "claude-project": "this project's .claude/skills", plugin: "an added plugin"
};
const fromWords = (scope: SkillScope, kind: Skill["kind"]): string => kind === "command" ? SCOPE_WORDS[scope].replace(/skills$/, scope.startsWith("pi-") ? "prompts" : "commands") : SCOPE_WORDS[scope];
const REVIEW = (name: string): string => `A person reviews it with: amc skills review ${cleanLabel(name)}`;
/** A catalog problem's words, printable: control and invisible characters replaced, bounded. */
const plain = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu, "?").slice(0, 300);

type Decision = { readonly load: true; readonly tier: SkillTier; readonly accepted?: true } | { readonly load: false; readonly tier: SkillTier; readonly state: HeldState; readonly reason: string };

function tierOf(skill: Skill, tree: string | null, store: SkillTrustStore): { tier: SkillTier; decision: "accepted" | "rejected" | null; signature: SignatureVerdict } {
  const signature = tree === null ? { signed: false as const, reason: "no tree digest" } : verifySkillSignature(skill, tree);
  const decision = tree === null ? null : store.reviews[reviewKey(skill.directory ?? skill.sourcePath, tree)]?.decision ?? null;
  return { tier: signature.signed ? "signed" : decision === "accepted" ? "reviewed" : "unreviewed", decision, signature };
}

function decide(skill: Skill, scope: SkillScope, { digest: tree, problem }: ReturnType<typeof inspectSkillTree>, legacy: boolean, ctx: Context, inspection: SkillInspection): Decision {
  const name = skill.name;
  if (ctx.store === "corrupt") return { load: false, tier: "unreviewed", state: "unreadable", reason: "the skill review store is unreadable, so no skill outside the shipped ones loads; move <AMC home>/state/skill-trust.json aside and review again" };
  const { tier, decision, signature } = tierOf(skill, tree, ctx.store);
  if (decision === "rejected") return { load: false, tier, state: "rejected", reason: "a person rejected this version of it" };
  if (!ctx.floorAllowsUnreviewed && tier !== "signed" && tier !== "builtin")
    return { load: false, tier, state: "floor", reason: "the organisation floor (extensions.unreviewedSkills: false) lets only signed skills load" };
  const loads = { load: true as const, tier, ...(decision === "accepted" ? { accepted: true as const } : {}) };
  if (legacy) return loads;
  // L4: every file of the folder is scanned; one AMC cannot scan (binary, oversize) quarantines it unless signed.
  const files = inspection.scan;
  const flagged = inspection.instructions !== null || files?.flagged === true;
  const opaque = files?.opaque === true;
  // A person's acceptance covers the scan findings they were shown (the HP-20 rule then keeps SKILL.md's from the model).
  if (decision === "accepted" || (tier === "signed" && !flagged)) return loads;
  if (tree === null) return { load: false, tier, state: "unreadable", reason: `it cannot be reviewed or signed: ${problem ?? "it could not be read whole"}` };
  if (flagged) return { load: false, tier, state: "quarantined", reason: `AMC's scan flagged its text, so it is quarantined. ${REVIEW(name)}` };
  if (opaque) return { load: false, tier, state: "quarantined", reason: `it holds a file AMC cannot scan (binary or over 256 KiB), so it is quarantined unless signed. ${REVIEW(name)}` };
  const unsigned = signature.signed ? "" : signature.reason === "no signature" ? "" : ` Its signature was not accepted: ${signature.reason}.`;
  return { load: false, tier, state: "unreviewed", reason: `it comes from ${fromWords(scope, skill.kind)} and nobody has reviewed it on this machine.${unsigned} ${REVIEW(name)}` };
}

const named = (skill: Skill, namespace: string | undefined): Skill => namespace === undefined ? skill : { ...skill, name: `${namespace}:${skill.name}` };

interface Entry { readonly winner: GovernedSkill | HeldSkill; readonly shadows: string[]; readonly alsoHeld: readonly HeldSkill[] }

function govern(read: Skill, layer: SkillScope, ctx: Context, source?: string): GovernedSkill | HeldSkill {
  const at = placeOfSkill(read), closedBy = onlyWhenAsked(ctx.switches, at, read.disableModelInvocation === true);
  const skill: Skill = closedBy === null ? read : { ...read, disableModelInvocation: true };
  const personal = layer === "amc" ? ctx.personal.find(one => at.startsWith(one.folder)) : undefined;
  const files: SkillFolderFile[] = [];
  const scope = personal?.scope ?? layer, checked = inspectSkillTree(skill, files, ctx.reading?.read), tree = checked.digest;
  if (tree === TREE_CHANGED) {
    return { name: skill.name, kind: skill.kind, sourcePath: skill.sourcePath, state: "changed-this-session", skill,
      reason: "its files changed while AMC was reading them, so it was not loaded; try again",
      governance: { tier: "unreviewed", scope, treeSha256: null, origin: null, shadows: [] } };
  }
  const store = ctx.store === "corrupt" ? undefined : ctx.store;
  const origin = store?.marks[at]?.origin ?? (scope === "plugin" ? "plugin" : null);
  const legacy = layer === "amc" && origin === null && personal === undefined;
  const inspect = !legacy || ctx.reading !== undefined;
  const main = files.find(file => file.path === basename(skill.sourcePath));
  const inspection = {
    scan: inspect && tree !== null ? scanSkillFiles(files, basename(skill.sourcePath)) : null,
    instructions: inspect ? scanSkill(skill, main?.bytes.toString("utf8") ?? "") : null,
    files
  };
  ctx.reading?.inspect(skill, inspection);
  const decision = decide(skill, scope, checked, legacy, ctx, inspection);
  const governance: SkillGovernance = { tier: decision.tier, scope, treeSha256: tree, origin, shadows: [], ...(decision.load && decision.accepted ? { accepted: true as const } : {}), ...(source === undefined ? {} : { source }), ...(closedBy === null ? {} : { onlyWhenAsked: closedBy }) };
  return decision.load ? { ...skill, governance }
    : { name: skill.name, kind: skill.kind, sourcePath: skill.sourcePath, state: decision.state, reason: decision.reason, governance, skill };
}

function unreadable(name: string, sourcePath: string, scope: SkillScope, detail: string): HeldSkill {
  return { name, kind: "unknown", sourcePath, state: "unreadable", reason: `it could not be read: ${plain(detail)}`,
    governance: { tier: "unreviewed", scope, treeSha256: null, origin: null, shadows: [] } };
}

/** Skills compete by name. What is wrong with a whole folder (`*root:1`) is told for each folder. */
const entryKey = (one: { readonly name: string; readonly sourcePath: string }): string => one.name.startsWith("*") ? `${one.name}\n${one.sourcePath}` : one.name;

/**
 * A later layer wins a name, except (L3) that a held skill never hides a loadable one of the same name: the loadable one
 * stays the winner and the held one is still listed. A catalog problem in AMC's own roots shadows as before.
 */
function place(entries: Map<string, Entry>, next: GovernedSkill | HeldSkill): void {
  const key = entryKey(next), before = entries.get(key);
  if (before !== undefined && !("state" in before.winner) && "state" in next && next.skill !== undefined) {
    entries.set(key, { ...before, alsoHeld: [...before.alsoHeld, next] });
    return;
  }
  entries.set(key, { winner: next, shadows: before === undefined ? [] : [...before.shadows, before.winner.sourcePath], alsoHeld: before?.alsoHeld ?? [] });
}

/** A task that comes with AMC. Nobody has to accept it, and an organisation that lets only signed skills load lets it load too. */
function comesWithAmc({ skill: read, bytes, treeSha256 }: ReturnType<typeof readyTasks>[number], ctx: Context): GovernedSkill {
  const closedBy = onlyWhenAsked(ctx.switches, read.sourcePath, read.disableModelInvocation === true), files = [{ path: "SKILL.md", bytes }];
  const skill: Skill = closedBy === null ? read : { ...read, disableModelInvocation: true };
  ctx.reading?.inspect(skill, { scan: scanSkillFiles(files), instructions: null, files });
  return { ...skill, governance: { tier: "builtin", scope: "amc", treeSha256, origin: null, shadows: [], ...(closedBy === null ? {} : { onlyWhenAsked: closedBy }) } };
}

/**
 * A link in `~/.claude/skills` or in pi's folder that points at exactly the folder of the same name in `~/.agents/skills`, as programs that
 * share skills make it. AMC reads nothing through it: the folder itself is read in its own layer and needs its own review.
 */
function pointsAtItsTwin(problem: { readonly name: string; readonly sourcePath: string; readonly reason: string }, entries: ReadonlyMap<string, Entry>): boolean {
  if (problem.reason !== "symbolic-link skill source refused" || !entries.has(problem.name)) return false;
  try {
    const target = resolve(realSkillPath(dirname(problem.sourcePath)), readlinkSync(problem.sourcePath)), twin = join(sharedAgentsFolder("skills"), problem.name);
    return target === twin || join(realSkillPath(dirname(target)), basename(target)) === twin;
  } catch { return false; } // it is gone or cannot be read, so it stays refused
}

/** Read every layer and decide each skill. The result's `skills` holds only what may load; `held` the rest, without text. */
export function governedSkillCatalog(roots: readonly string[], opts: GovernOptions = {}): GovernedSkillCatalog {
  return finishCatalog(governedSkillSteps(roots, opts));
}

export function* governedSkillSteps(roots: readonly string[], opts: GovernOptions, reading?: SkillReading): Generator<void, GovernedSkillCatalog> {
  const store = readSkillTrust(opts);
  const personal = personalFolders(opts);
  const ctx: Context = { store, switches: readSkillSwitches(opts), personal, ...(reading && { reading }), floorAllowsUnreviewed: managedExtensionRefusal(loadManagedState(), "unreviewedSkills") === null };
  const isPersonal = (root: string): boolean => personal.some(one => one.folder === realSkillPath(root) + sep);
  const home = roots.filter(isPersonal), project = roots.filter(root => !isPersonal(root));
  // Read apart when both are there, so a large or broken home cannot empty the project's own skills.
  const apart: SkillCatalog[] = [];
  const options = reading ? { read: reading.read, ...(reading.name !== undefined && { onlyName: reading.name }) } : {};
  for (const group of home.length > 0 && project.length > 0 ? [home, project] : [roots]) {
    apart.push(yield* skillCatalogSteps(group, undefined, options));
  }
  const base = apart.reduce((lower, upper) => overlaySkillCatalogs(lower, upper));
  const entries = new Map<string, Entry>();
  for (const task of roots.length === 0 ? [] : readyTasks()) if (reading?.name === undefined || reading.name === task.skill.name) entries.set(task.skill.name, { winner: comesWithAmc(task, ctx), shadows: [], alsoHeld: [] });
  for (const layer of newLayers(roots, store, opts)) for (const commands of APART.includes(layer.scope) ? ["only", false] as const : [layer.commands ?? false] as const) {
    const onlyName = layer.namespace && reading?.name ? reading.name.slice(layer.namespace.length + 1) : reading?.name;
    const catalog = yield* skillCatalogSteps([layer.root], undefined, { ...options, ...(onlyName !== undefined && { onlyName }), commands });
    for (const skill of catalog.skills) {
      yield;
      place(entries, govern(named(skill, layer.namespace), layer.scope, ctx, layer.source));
    }
    for (const problem of catalog.problems) {
      if ((layer.scope === "claude-home" || layer.scope === "pi-home") && pointsAtItsTwin(problem, entries)) continue;
      place(entries, unreadable(layer.namespace === undefined ? problem.name : `${layer.namespace}:${problem.name}`, problem.sourcePath, layer.scope, problem.reason));
    }
  }
  for (const own of apart) {
    for (const problem of own.problems) place(entries, unreadable(problem.name, problem.sourcePath, "amc", problem.reason));
    for (const skill of own.skills) {
      yield;
      place(entries, govern(skill, "amc", ctx));
    }
  }
  const all: (GovernedSkill | HeldSkill)[] = [...entries.values()].flatMap(({ winner, shadows, alsoHeld }) => [{ ...winner, governance: { ...winner.governance, shadows } }, ...alsoHeld]);
  const amcProblems = new Set(base.problems.map(entryKey));
  return { ...base,
    skills: all.filter((one): one is GovernedSkill => !("state" in one)).sort((a, b) => a.name.localeCompare(b.name)),
    held: all.filter((one): one is HeldSkill => "state" in one && !amcProblems.has(entryKey(one))).sort((a, b) => a.name.localeCompare(b.name)) };
}

/**
 * At load time: do the skill's files still hash to the digest its tier (and any review or signature) was decided on?
 * Called by every loader just before the text is handed over; false means hold it as changed. A legacy skill too
 * large to digest has no tree digest and is checked by its SKILL.md digest alone.
 */
export function stillAsDecided(skill: GovernedSkill): boolean {
  const ready = readyAsWritten(skill);
  if (ready !== null) return ready;
  const now = skillTreeDigest(skill);
  if (now === TREE_CHANGED) return false;
  return skill.governance.treeSha256 === null || now === skill.governance.treeSha256;
}
