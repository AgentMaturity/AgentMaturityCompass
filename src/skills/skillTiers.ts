import { homedir } from "node:os";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { basename, dirname, join } from "node:path";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { buildSkillCatalog, type Skill, type SkillCatalog } from "./skillCatalog.js";
import { scanSkill } from "./skillPrompt.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { skillTreeDigest, TREE_CHANGED } from "./skillTree.js";
import { verifySkillSignature, type SignatureVerdict } from "./skillSignature.js";
import { markSkills, readSkillTrust, realSkillPath, reviewKey, type SkillTrustOptions, type SkillTrustStore } from "./skillTrustStore.js";
import { pluginSkillLayers } from "./claudePlugins.js";

/**
 * HP-29: skill discovery with tiers, quarantine and provenance, on top of the existing catalog.
 *
 * WHERE SKILLS COME FROM, lowest precedence first (a later layer wins a name clash, and the loser is named):
 *   1. `~/.claude/skills` (Claude Code's home skills; `AMC_CLAUDE_HOME` moves the `.claude` folder),
 *   2. the skills of plugins a person added (`amc skills add-plugin`), named `<plugin>:<skill>`,
 *   3. each project `.claude/skills` beside an `.amc/skills` the caller already admitted (so only in a trusted folder),
 *   4. AMC's own roots, exactly as `workspaceSkillRoots` returns them.
 * Newly read roots sit below AMC's own, so they can never shadow a skill that loads today. Each new layer is read as its
 * own catalog with its own limits, so a large, broken or symbolic-link root there cannot empty AMC's own catalog.
 *
 * WHO LOADS. A skill's tier is `signed` (its SKILL.sig.json verifies against a key in the machine's trust list),
 * `reviewed` (a person accepted this exact tree digest at this path on this machine) or `unreviewed` (no shipped
 * `builtin` skills exist yet). A skill from AMC's own roots with no mark loads as before HP-29, unless the organisation
 * floor sets `extensions.unreviewedSkills: false` (then only signed skills load). Every other skill (a new root, or a mark:
 * agent-authored, imported, from a plugin) loads only when signed or reviewed; with a scan finding it is quarantined
 * until a person reviews it, even when signed. A skill that appeared or changed since the session's baseline never loads
 * in that session and is marked for review. Held skills are returned apart, with no text, so nothing about them can
 * reach the model.
 */
export type SkillTier = "builtin" | "signed" | "reviewed" | "unreviewed";
export type SkillScope = "amc" | "claude-home" | "claude-project" | "plugin";
export type HeldState = "unreviewed" | "quarantined" | "rejected" | "changed-this-session" | "floor" | "unreadable";
export interface SkillGovernance {
  readonly tier: SkillTier;
  readonly scope: SkillScope;
  readonly treeSha256: string | null;
  readonly origin: "agent-authored" | "imported" | "plugin" | null;
  /** Source paths of skills of the same name this one shadows. */
  readonly shadows: readonly string[];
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
/** Skill name to tree digest (or SKILL.md digest) when a session started. */
export type SkillBaseline = ReadonlyMap<string, string>;
export interface GovernOptions extends SkillTrustOptions {
  readonly baseline?: SkillBaseline;
  /** The `.claude` folder whose `skills` are read; default `$AMC_CLAUDE_HOME`, else `~/.claude`. */
  readonly claudeHome?: string;
}

interface Layer { readonly root: string; readonly scope: SkillScope; readonly namespace?: string }

export function defaultClaudeHome(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.AMC_CLAUDE_HOME?.trim();
  return set !== undefined && set.length > 0 ? set : join(homedir(), ".claude");
}

/** The new layers for these AMC roots. An empty root list (a schema listing) reads nothing at all. */
function newLayers(roots: readonly string[], store: SkillTrustStore | "corrupt", opts: GovernOptions): Layer[] {
  if (roots.length === 0) return [];
  const projects = roots.filter(root => basename(root) === "skills" && basename(dirname(root)) === ".amc")
    .map(root => ({ root: join(dirname(dirname(root)), ".claude", "skills"), scope: "claude-project" as const }));
  const plugins = store === "corrupt" ? [] : pluginSkillLayers(store.plugins).map(layer => ({ ...layer, scope: "plugin" as const }));
  return [{ root: join(opts.claudeHome ?? defaultClaudeHome(opts.env), "skills"), scope: "claude-home" }, ...plugins, ...projects];
}

interface Context {
  readonly store: SkillTrustStore | "corrupt";
  readonly floorAllowsUnreviewed: boolean;
  readonly baseline: SkillBaseline | undefined;
  readonly changed: string[];
}

const SCOPE_WORDS: Readonly<Record<SkillScope, string>> = {
  amc: "AMC's skill folders", "claude-home": "~/.claude/skills", "claude-project": "this project's .claude/skills", plugin: "an added plugin"
};
const REVIEW = (name: string): string => `A person reviews it with: amc skills review ${cleanLabel(name)}`;
/** A catalog problem's words, printable: control and invisible characters replaced, bounded. */
const plain = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu, "?").slice(0, 300);

type Decision = { readonly load: true; readonly tier: SkillTier } | { readonly load: false; readonly tier: SkillTier; readonly state: HeldState; readonly reason: string };

function tierOf(skill: Skill, tree: string | null, store: SkillTrustStore): { tier: SkillTier; decision: "accepted" | "rejected" | null; signature: SignatureVerdict } {
  const signature = tree === null ? { signed: false as const, reason: "no tree digest" } : verifySkillSignature(skill, tree);
  const decision = tree === null ? null : store.reviews[reviewKey(skill.directory ?? skill.sourcePath, tree)]?.decision ?? null;
  return { tier: signature.signed ? "signed" : decision === "accepted" ? "reviewed" : "unreviewed", decision, signature };
}

function decide(skill: Skill, scope: SkillScope, tree: string | null, legacy: boolean, ctx: Context): Decision {
  const name = skill.name;
  if (ctx.store === "corrupt") return { load: false, tier: "unreviewed", state: "unreadable", reason: "the skill review store is unreadable, so no skill outside the shipped ones loads; move <AMC home>/state/skill-trust.json aside and review again" };
  if (ctx.baseline !== undefined && ctx.baseline.get(name) !== (tree ?? skill.digest)) {
    ctx.changed.push(skill.directory ?? skill.sourcePath);
    return { load: false, tier: "unreviewed", state: "changed-this-session", reason: `it was written or changed during this session, so it does not load until the session ends and a person reviews it. ${REVIEW(name)}` };
  }
  const { tier, decision, signature } = tierOf(skill, tree, ctx.store);
  if (decision === "rejected") return { load: false, tier, state: "rejected", reason: "a person rejected this version of it" };
  if (!ctx.floorAllowsUnreviewed && tier !== "signed" && tier !== "builtin")
    return { load: false, tier, state: "floor", reason: "the organisation floor (extensions.unreviewedSkills: false) lets only signed skills load" };
  if (legacy) return { load: true, tier };
  const flagged = scanSkill(skill) !== null;
  // A person's acceptance covers the scan finding they were shown (the HP-20 rule then keeps it from the model).
  if (decision === "accepted" || (tier === "signed" && !flagged)) return { load: true, tier };
  if (tree === null) return { load: false, tier, state: "unreadable", reason: "its folder is too large or could not be read, so it cannot be reviewed or signed" };
  if (flagged) return { load: false, tier, state: "quarantined", reason: `AMC's scan flagged its text, so it is quarantined. ${REVIEW(name)}` };
  const unsigned = signature.signed ? "" : signature.reason === "no signature" ? "" : ` Its signature was not accepted: ${signature.reason}.`;
  return { load: false, tier, state: "unreviewed", reason: `it comes from ${SCOPE_WORDS[scope]} and nobody has reviewed it on this machine.${unsigned} ${REVIEW(name)}` };
}

const named = (skill: Skill, namespace: string | undefined): Skill => namespace === undefined ? skill : { ...skill, name: `${namespace}:${skill.name}` };

interface Entry { readonly winner: GovernedSkill | HeldSkill; readonly shadows: string[] }

function govern(skill: Skill, scope: SkillScope, ctx: Context): GovernedSkill | HeldSkill {
  const tree = skillTreeDigest(skill);
  if (tree === TREE_CHANGED) {
    return { name: skill.name, kind: skill.kind, sourcePath: skill.sourcePath, state: "changed-this-session", skill,
      reason: "its files changed while AMC was reading them, so it was not loaded; try again",
      governance: { tier: "unreviewed", scope, treeSha256: null, origin: null, shadows: [] } };
  }
  const store = ctx.store === "corrupt" ? undefined : ctx.store;
  const origin = store?.marks[realSkillPath(skill.directory ?? skill.sourcePath)]?.origin ?? (scope === "plugin" ? "plugin" : null);
  const decision = decide(skill, scope, tree, scope === "amc" && origin === null, ctx);
  const governance: SkillGovernance = { tier: decision.tier, scope, treeSha256: tree, origin, shadows: [] };
  return decision.load ? { ...skill, governance }
    : { name: skill.name, kind: skill.kind, sourcePath: skill.sourcePath, state: decision.state, reason: decision.reason, governance, skill };
}

function unreadable(name: string, sourcePath: string, scope: SkillScope, detail: string): HeldSkill {
  return { name, kind: "unknown", sourcePath, state: "unreadable", reason: `it could not be read: ${plain(detail)}`,
    governance: { tier: "unreviewed", scope, treeSha256: null, origin: null, shadows: [] } };
}

function place(entries: Map<string, Entry>, next: GovernedSkill | HeldSkill): void {
  const before = entries.get(next.name);
  entries.set(next.name, { winner: next, shadows: before === undefined ? [] : [...before.shadows, before.winner.sourcePath] });
}

/** Read every layer and decide each skill. The result's `skills` holds only what may load; `held` the rest, without text. */
export function governedSkillCatalog(roots: readonly string[], opts: GovernOptions = {}): GovernedSkillCatalog {
  const base = buildSkillCatalog(roots);
  const store = readSkillTrust(opts);
  const ctx: Context = { store, floorAllowsUnreviewed: managedExtensionRefusal(loadManagedState(), "unreviewedSkills") === null, baseline: opts.baseline, changed: [] };
  const entries = new Map<string, Entry>();
  for (const layer of newLayers(roots, store, opts)) {
    const catalog = buildSkillCatalog([layer.root], undefined, { commands: false });
    for (const skill of catalog.skills) place(entries, govern(named(skill, layer.namespace), layer.scope, ctx));
    for (const problem of catalog.problems) {
      place(entries, unreadable(layer.namespace === undefined ? problem.name : `${layer.namespace}:${problem.name}`, problem.sourcePath, layer.scope, problem.reason));
    }
  }
  for (const problem of base.problems) place(entries, unreadable(problem.name, problem.sourcePath, "amc", problem.reason));
  for (const skill of base.skills) place(entries, govern(skill, "amc", ctx));
  const unmarked = store === "corrupt" ? [] : ctx.changed.filter(path => store.marks[realSkillPath(path)] === undefined);
  if (unmarked.length > 0) markChanged(unmarked, opts);
  const all: (GovernedSkill | HeldSkill)[] = [...entries.values()].map(({ winner, shadows }) => ({ ...winner, governance: { ...winner.governance, shadows } }));
  const amcProblems = new Set(base.problems.map(problem => problem.name));
  return { ...base,
    skills: all.filter((one): one is GovernedSkill => !("state" in one)).sort((a, b) => a.name.localeCompare(b.name)),
    held: all.filter((one): one is HeldSkill => "state" in one && !amcProblems.has(one.name)).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Every root a write could land a skill in (AMC's, the `commands` beside them, the AMC home, the new layers), for marking. */
export function skillMarkRoots(roots: readonly string[], opts: GovernOptions = {}): { readonly root: string; readonly unit: "folder" | "file" }[] {
  const amc = [...roots, join(resolveAmcHome({ env: opts.env }), "skills")];
  return [...amc.map(root => ({ root, unit: "folder" as const })), ...amc.map(root => ({ root: join(dirname(root), "commands"), unit: "file" as const })),
    ...newLayers(amc, readSkillTrust(opts), opts).map(layer => ({ root: layer.root, unit: "folder" as const }))];
}

/** A skill changed in-session is marked for review; when the mark cannot be written it is still held (said on stderr). */
function markChanged(paths: readonly string[], opts: SkillTrustOptions): void {
  try { markSkills(paths, { origin: "agent-authored", from: "written or changed during a session" }, opts); }
  catch (error) { process.stderr.write(`AMC could not mark ${paths.length} changed skill(s) for review: ${error instanceof Error ? error.message : String(error)}\n`); }
}

/**
 * At load time: do the skill's files still hash to the digest its tier (and any review or signature) was decided on?
 * Called by every loader just before the text is handed over; false means hold it as changed. A legacy skill too
 * large to digest has no tree digest and is checked by its SKILL.md digest alone.
 */
export function stillAsDecided(skill: GovernedSkill): boolean {
  const now = skillTreeDigest(skill);
  if (now === TREE_CHANGED) return false;
  return skill.governance.treeSha256 === null || now === skill.governance.treeSha256;
}

/** What a session starts from: every skill's tree digest (SKILL.md digest when it has none), held ones included. */
export function skillBaseline(catalog: GovernedSkillCatalog): SkillBaseline {
  const entries: [string, string][] = catalog.skills.map(skill => [skill.name, skill.governance.treeSha256 ?? skill.digest]);
  for (const held of catalog.held) {
    if (held.skill !== undefined) entries.push([held.name, held.governance.treeSha256 ?? held.skill.digest]);
  }
  return new Map(entries);
}
