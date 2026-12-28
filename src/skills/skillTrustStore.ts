import { houseChanged } from "../org/houseEvents.js";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { getMode } from "../mode/mode.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { agentMarker } from "../vault/operatorContext.js";

/**
 * HP-29: what this machine knows about skills beyond their files, kept beside the folder-trust store
 * (`<AMC home>/state/skill-trust.json`, 0600, written atomically under a lock), never in a workspace.
 *
 * - reviews: a person's decision on one skill at one source path and one tree digest. A changed byte is a new digest,
 *   so the old decision no longer applies.
 * - marks: skills that need a person's review even in a root whose skills otherwise load as they did before HP-29: one
 *   an agent wrote or changed, one `amc import` copied in, one a plugin brought.
 * - plugins: plugin folders a person added from a local path or fetched with `--git` (HP-30), with the manifest digest
 *   at the time and, for a fetched one, its URL and commit. This store is not signed (0600, written under a lock); the
 *   signed copy of a plugin skill's source is the session's NATIVE_SKILL_DISCOVERY row.
 *
 * Only a person records a review: a process with an agent marker, or a workspace in agent mode, is refused, as
 * `recordFolderConsent` does (HP-49 is the known limit: a same-user program that hides the markers). Anyone may add a
 * mark, because a mark only takes loading away.
 */
export const SKILL_TRUST_REL = "state/skill-trust.json";
const MAX_BYTES = 4 * 1024 * 1024;
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const reviewSchema = z.strictObject({ name: z.string().min(1).max(200), sourcePath: z.string().min(1), treeSha256: sha,
  decision: z.enum(["accepted", "rejected"]), at: z.iso.datetime(), by: z.literal("command") });
// HP-30: a plugin fetched with `--git` keeps where it came from: an https URL (never with credentials) and the full commit.
const gitSourceSchema = z.strictObject({ url: z.string().max(2048).regex(/^https:\/\/[a-z0-9.:[\]-]+(?:[/?#][\x21-\x7e]*)?$/), commit: z.string().regex(/^[0-9a-f]{40}$/),
  /** The branch or tag that a person named: a newer version is looked for there. */ ref: z.string().max(200).optional() });
const markSchema = z.strictObject({ origin: z.enum(["agent-authored", "imported", "plugin"]), at: z.iso.datetime(),
  from: z.string().max(4096).optional(), /** Where exactly an imported skill stands. */ source: gitSourceSchema.extend({ folder: z.string().max(1024) }).optional() });
const pluginSchema = z.strictObject({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), root: z.string().min(1), manifestSha256: sha,
  source: gitSourceSchema.optional(), addedAt: z.iso.datetime() });
const storeSchema = z.strictObject({ type: z.literal("amc.skill-trust"), version: z.literal(1),
  reviews: z.record(z.string(), reviewSchema), marks: z.record(z.string(), markSchema), plugins: z.array(pluginSchema).max(256) });

export type SkillReview = z.infer<typeof reviewSchema>;
export type SkillMark = z.infer<typeof markSchema>;
export type AddedPlugin = z.infer<typeof pluginSchema>;
export type SkillTrustStore = z.infer<typeof storeSchema>;
export interface SkillTrustOptions { readonly env?: NodeJS.ProcessEnv; readonly amcHome?: string }

const EMPTY: SkillTrustStore = Object.freeze({ type: "amc.skill-trust", version: 1, reviews: {}, marks: {}, plugins: [] });
const homeOf = (opts: SkillTrustOptions): string => opts.amcHome ?? resolveAmcHome({ env: opts.env });

/** The real path of a skill's directory or file; for one not written yet, its nearest existing parent's real path plus the rest. */
export function realSkillPath(path: string): string {
  const absolute = resolve(path);
  // native: the on-disk spelling on a case-insensitive file system, so `.Claude/Skills` and `.claude/skills` are one path.
  try { return realpathSync.native(absolute); } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(realSkillPath(parent), basename(absolute));
  }
}
export const reviewKey = (sourcePath: string, treeSha256: string): string => sha256Hex(`${realSkillPath(sourcePath)}\n${treeSha256}`);

/** The store, an empty one when absent, or "corrupt" (every skill that needs a record is then held: fail closed). */
export function readSkillTrust(opts: SkillTrustOptions = {}): SkillTrustStore | "corrupt" {
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(homeOf(opts), SKILL_TRUST_REL, MAX_BYTES); } catch { return "corrupt"; }
  if (bytes === null) return EMPTY;
  try { return storeSchema.parse(parseCanonicalJson(bytes)); } catch { return "corrupt"; }
}

function writeSkillTrust(opts: SkillTrustOptions, change: (store: SkillTrustStore) => SkillTrustStore): void {
  const home = homeOf(opts);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  ensureContainedDir(home, "state");
  withControlFileLock({ root: `${home}/state`, name: "skill-trust", operation: () => {
    const current = readSkillTrust(opts);
    if (current === "corrupt") throw new Error(`the skill review store at ${home}/${SKILL_TRUST_REL} is unreadable; move it aside and review the skills again`);
    writeContained(home, SKILL_TRUST_REL, canonicalize(storeSchema.parse(change(current))), 0o600);
  } });
  houseChanged(home, "SKILLS_CHANGED");
}

/** Why this process may not record a person's decision, or null. */
export function agentDecisionRefusal(workspace: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (agentMarker(env) !== null) return "this process belongs to an AI agent, and an agent can never review, accept or un-quarantine a skill; a person runs amc skills review";
  try {
    if (getMode(workspace) === "agent") return "this workspace is in agent mode, so a skill review cannot be recorded here; a person runs amc skills review";
  } catch (error) {
    return `the workspace mode could not be read (${error instanceof Error ? error.message : "unknown error"}), so no review is recorded`;
  }
  return null;
}

/** Record a person's decision on this skill as it is now. Throws for an agent's process or an unwritable store. */
export function recordSkillReview(review: Omit<SkillReview, "at" | "by">, workspace: string, opts: SkillTrustOptions = {}): SkillReview {
  const refusal = agentDecisionRefusal(workspace, opts.env ?? process.env);
  if (refusal !== null) throw new Error(refusal);
  const record: SkillReview = { ...review, sourcePath: realSkillPath(review.sourcePath), at: new Date().toISOString(), by: "command" };
  writeSkillTrust(opts, store => ({ ...store, reviews: { ...store.reviews, [reviewKey(record.sourcePath, record.treeSha256)]: record } }));
  return record;
}

/**
 * Mark skills (directories or command files) as needing a person's review. Never refused: a mark only tightens. Whatever
 * is copied in waits like a new skill, so an "imported" mark also ends the yes that the same version had at this place.
 */
export function markSkills(paths: readonly string[], mark: Omit<SkillMark, "at">, opts: SkillTrustOptions = {}): void {
  if (paths.length === 0) return;
  const at = new Date().toISOString(), places = new Set(paths.map(path => realSkillPath(path)));
  const ends = (review: SkillReview): boolean => mark.origin === "imported" && review.decision === "accepted" && places.has(review.sourcePath);
  writeSkillTrust(opts, store => ({ ...store, reviews: Object.fromEntries(Object.entries(store.reviews).filter(([, review]) => !ends(review))),
    marks: { ...store.marks, ...Object.fromEntries([...places].map(path => [path, { ...mark, at }])) } }));
}

/** Why this process may not add, switch or remove a plugin, or null. */
export function pluginDecisionRefusal(workspace: string, env: NodeJS.ProcessEnv = process.env): string | null {
  return agentDecisionRefusal(workspace, env)?.replace("review, accept or un-quarantine a skill", "add a plugin").replace("amc skills review", "amc skills add-plugin") ?? null;
}

/** Add (or replace by name) a local plugin folder. A person's step, refused for an agent's process like a review. */
export function recordAddedPlugin(plugin: Omit<AddedPlugin, "addedAt">, workspace: string, opts: SkillTrustOptions = {}): AddedPlugin {
  const refusal = pluginDecisionRefusal(workspace, opts.env ?? process.env);
  if (refusal !== null) throw new Error(refusal);
  const record: AddedPlugin = { ...plugin, root: realSkillPath(plugin.root), addedAt: new Date().toISOString() };
  writeSkillTrust(opts, store => ({ ...store, plugins: [...store.plugins.filter(one => one.name !== record.name), record] }));
  return record;
}

/** Forget an added plugin. Its folder and the decisions about its skills stay. A person's step too. */
export function forgetPlugin(name: string, workspace: string, opts: SkillTrustOptions = {}): void {
  const refusal = pluginDecisionRefusal(workspace, opts.env ?? process.env);
  if (refusal !== null) throw new Error(refusal);
  writeSkillTrust(opts, store => ({ ...store, plugins: store.plugins.filter(one => one.name !== name) }));
}
