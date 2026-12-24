import { houseChanged } from "../org/houseEvents.js";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import type { SkillTrustOptions } from "./skillTrustStore.js";

/**
 * "Only when I ask": the skills an AI may not start by itself on this computer, one of them or all. A person's `/name`
 * works on. A switch belongs to the place of a skill and not to its version, so it stays when the skill changes.
 *
 * It is a file of its own (`<AMC home>/state/skill-switches.json`) because the store of decisions is read strictly: a word
 * more in it would make an older AMC refuse every accepted skill. A switch only takes something away. While AMC cannot
 * read this file, no AI starts a skill by itself, and nothing of an added plugin loads. `plugins` holds the names of the
 * plugins that are switched off.
 */
export const SKILL_SWITCHES_REL = "state/skill-switches.json";
const MAX_BYTES = 4 * 1024 * 1024;
const closedSchema = z.strictObject({ at: z.iso.datetime(), by: z.string().min(1).max(200) });
const fileSchema = z.strictObject({ type: z.literal("amc.skill-switches"), version: z.literal(1), all: closedSchema.optional(),
  only: z.record(z.string().regex(/^[0-9a-f]{64}$/), closedSchema), plugins: z.record(z.string().min(1).max(64), closedSchema).optional() });
export type SkillSwitches = z.infer<typeof fileSchema>;
/** What keeps an AI from starting a skill by itself: the skill's own file, the switch for all skills, or the one for this skill. */
export type OnlyWhenAsked = "file" | "all" | "skill";

const homeOf = (opts: SkillTrustOptions): string => opts.amcHome ?? resolveAmcHome({ env: opts.env });
const none = (): SkillSwitches => ({ type: "amc.skill-switches", version: 1, only: {} });

export function readSkillSwitches(opts: SkillTrustOptions = {}): SkillSwitches | "corrupt" {
  try {
    const bytes = readContainedOrNull(homeOf(opts), SKILL_SWITCHES_REL, MAX_BYTES);
    return bytes === null ? none() : fileSchema.parse(parseCanonicalJson(bytes));
  } catch { return "corrupt"; }
}

/** Is this one skill closed, whatever the switch for all says? */
export const isClosed = (switches: SkillSwitches | "corrupt", realPlace: string): boolean => switches === "corrupt" || Object.hasOwn(switches.only, sha256Hex(realPlace));

/** `realPlace`: the skill's folder, or its command file, by its real path (`realSkillPath`). */
export function onlyWhenAsked(switches: SkillSwitches | "corrupt", realPlace: string, closedByItsFile: boolean): OnlyWhenAsked | null {
  if (closedByItsFile) return "file";
  if (switches === "corrupt" || switches.all !== undefined) return "all";
  return isClosed(switches, realPlace) ? "skill" : null;
}

/** Did a person switch this plugin off? While the file cannot be read, AMC does not know, so every plugin is off. */
export const isPluginOff = (switches: SkillSwitches | "corrupt", name: string): boolean => switches === "corrupt" || Object.hasOwn(switches.plugins ?? {}, name);

const without = <T>(record: Readonly<Record<string, T>>, keys: readonly string[]): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

type Note = z.infer<typeof closedSchema>;
function changeSwitches(by: string, opts: SkillTrustOptions, change: (now: SkillSwitches, note: Note) => SkillSwitches): void {
  const home = homeOf(opts);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  withControlFileLock({ root: ensureContainedDir(home, "state"), name: "skill-switches", operation: () => {
    const now = readSkillSwitches(opts);
    if (now === "corrupt") throw new Error(`${home}/${SKILL_SWITCHES_REL} cannot be read`);
    writeContained(home, SKILL_SWITCHES_REL, canonicalize(fileSchema.parse(change(now, { at: new Date().toISOString(), by }))), 0o600);
  } });
  houseChanged(home, "SKILLS_CHANGED");
}

/** Closes or opens the skills at these places, or all of them. The caller has made sure that a person decided it. */
export function switchSkills(which: readonly string[] | "all", closed: boolean, by: string, opts: SkillTrustOptions = {}): void {
  changeSwitches(by, opts, (now, note) => {
    const { all: _all, ...rest } = now;
    return which === "all" ? { ...rest, ...(closed ? { all: note } : {}) }
      : { ...now, only: { ...without(now.only, which.map(sha256Hex)), ...(closed ? Object.fromEntries(which.map(place => [sha256Hex(place), note])) : {}) } };
  });
}

/** Switches an added plugin off or on. */
export function switchPlugin(name: string, off: boolean, by: string, opts: SkillTrustOptions = {}): void {
  changeSwitches(by, opts, (now, note) => ({ ...now, plugins: { ...without(now.plugins ?? {}, [name]), ...(off ? { [name]: note } : {}) } }));
}
