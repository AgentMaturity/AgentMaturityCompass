/**
 * HL-14a: `amc eval suite run --variant <file>`, one arm of a comparison. The file is strict YAML or JSON
 * `{ id, role, personaFile?, switches? }`; everything wrong with it is refused here, before any attempt runs.
 */
import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { canonicalSwitches, HARNESS_SWITCH_NAMES, switchKeywordIn, type HarnessSwitchName } from "../agent/harnessSwitches.js";
import { sha256Hex } from "../utils/hash.js";
import { isWithin } from "../utils/pathSafety.js";
import { readNoFollow } from "./resumableRun.js";

/** A lowercase letter or digit, then up to 31 lowercase letters, digits or hyphens. */
export const VARIANT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_VARIANT_BYTES = 16 * 1024;
const MAX_PERSONA_BYTES = 64 * 1024;
const roles = z.enum(["control", "treatment", "baseline"]);
const fileSchema = z.strictObject({ id: z.string().regex(VARIANT_ID), role: roles, personaFile: z.string().min(1).optional(), switches: z.array(z.enum(HARNESS_SWITCH_NAMES)).optional() });

export interface LoadedVariant {
  readonly id: string;
  readonly role: z.infer<typeof roles>;
  /** In canonical order. */
  readonly switches: readonly HarnessSwitchName[];
  readonly persona?: string;
  readonly personaSha256: string | null;
}

/**
 * The repository's bounded no-follow read, plus R2 9: a file with more than one link (a hard link) is refused, since its
 * content may live in another folder. Null when the file does not exist.
 */
function readOneLink(path: string, max: number): string | null {
  // ponytail: the link count is read just before the no-follow open, not on its descriptor; a swap in between is not seen.
  const links = lstatSync(path, { throwIfNoEntry: false })?.nlink ?? 0;
  if (links > 1) throw new Error(`${path} is a hard link (${links} links); a variant or persona file must have one`);
  return readNoFollow(path, max);
}

/** The persona file: relative to the variant file, inside its folder by path and by its real location, not a link. */
function readPersona(variantPath: string, relativePath: string): string {
  const folder = dirname(variantPath);
  const target = resolve(folder, relativePath);
  const leaves = (): Error => new Error(`personaFile ${JSON.stringify(relativePath)} leaves the variant file's folder`);
  if (!isWithin(folder, target)) throw leaves();
  let parent: string;
  try { parent = realpathSync(dirname(target)); } catch { throw new Error(`personaFile ${JSON.stringify(relativePath)} not found`); }
  if (!isWithin(realpathSync(folder), parent)) throw leaves();
  const text = readOneLink(target, MAX_PERSONA_BYTES);
  if (text === null) throw new Error(`personaFile ${JSON.stringify(relativePath)} not found`);
  if (text.trim().length === 0) throw new Error(`personaFile ${JSON.stringify(relativePath)} is empty`);
  return text;
}

export function loadVariantFile(path: string): LoadedVariant {
  const absolute = resolve(path);
  const raw = readOneLink(absolute, MAX_VARIANT_BYTES);
  if (raw === null) throw new Error(`variant file ${absolute} not found`);
  let parsed: unknown;
  try { parsed = YAML.parse(raw); } catch (error) { throw new Error(`variant file ${absolute} is not valid YAML or JSON: ${error instanceof Error ? error.message : String(error)}`); }
  const checked = fileSchema.safeParse(parsed);
  if (!checked.success) throw new Error(`variant file ${absolute}: ${checked.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
  const { id, role, personaFile, switches = [] } = checked.data;
  const duplicate = switches.find((name, index) => switches.indexOf(name) !== index);
  if (duplicate !== undefined) throw new Error(`variant ${id}: duplicate switch ${duplicate}`);
  if (role === "control" && switches.length > 0) throw new Error(`control variant ${id} lists the switch ${switches[0]}; a control runs with every switch off`);
  const persona = personaFile === undefined ? undefined : readPersona(absolute, personaFile);
  const hit = role === "control" && persona !== undefined ? switchKeywordIn(persona) : null;
  if (hit !== null) throw new Error(`control variant ${id}: its persona contains "${hit.keyword}", a keyword of the switch ${hit.switch}; a control leaves every switch's feature out`);
  return { id, role, switches: canonicalSwitches(switches), ...(persona === undefined ? {} : { persona }), personaSha256: persona === undefined ? null : sha256Hex(persona) };
}

const routeSchema = z.strictObject({ providerId: z.string(), model: z.string(), baseUrl: z.string() });
/** The `variant` section of a results file: the arm, and the route it ran on (what `rank` compares). */
export const variantSectionSchema = z.strictObject({ id: z.string().regex(VARIANT_ID), role: roles, switches: z.array(z.enum(HARNESS_SWITCH_NAMES)),
  personaSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(), route: routeSchema.extend({ maxSteps: z.number().int().positive().nullable() }), judge: routeSchema.nullable() });
export type VariantSection = z.infer<typeof variantSectionSchema>;

/** Whether a stored section is one this build writes: well formed, switches in canonical order, and a control with none. */
export function variantSectionHolds(value: unknown): boolean {
  return variantSectionProblem(value) === null;
}

/** The first field of a stored section that this build would not write, or null when it holds. */
export function variantSectionProblem(value: unknown): string | null {
  const parsed = variantSectionSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return String(issue.path[0] ?? (issue as { keys?: string[] }).keys?.[0] ?? "(root)");
  }
  const { role, switches } = parsed.data;
  if (canonicalSwitches(switches).join(",") !== switches.join(",")) return "switches";
  return role === "control" && switches.length > 0 ? "role" : null;
}
