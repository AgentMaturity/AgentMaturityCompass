/**
 * What an owner decided about instruction files: names in `.amc/instruction-files.yaml`, signed. Without a good signature
 * nothing is left out, so nobody can take a rule away from an AI by writing this file, and no file from above this folder
 * (./aboveFiles.ts) counts, so nobody can bring one in either.
 */
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { guardrailsPart } from "../../guide/guideGenerator.js";
import { signFileWithAuditor, verifySignedFileWithAuditor } from "../../org/orgSigner.js";
import { writeContained } from "../../utils/containedFs.js";

const FILE = ".amc/instruction-files.yaml";
const schema = z.strictObject({ version: z.literal(1), leaveOut: z.array(z.string().min(1).max(4_096)).max(256),
  above: z.array(z.strictObject({ name: z.string().min(1).max(4_096), sha256: z.string().regex(/^[a-f0-9]{64}$/), counts: z.boolean() })).max(256).optional() });

export interface AboveChoice { readonly sha256: string; readonly counts: boolean }

export interface LeftOut {
  readonly names: ReadonlySet<string>;
  /** Files from above this folder that somebody decided about, with the checksum of the text that they decided about. */
  readonly above: ReadonlyMap<string, AboveChoice>;
  /** The list is there and its signature is not good, so every file counts. */
  readonly broken: boolean;
}

export function leftOutFiles(workspace: string): LeftOut {
  const path = join(workspace, FILE);
  if (!existsSync(path)) return { names: new Set(), above: new Map(), broken: false };
  try {
    const bytes = readFileSync(path);
    if (!verifySignedFileWithAuditor(workspace, path, bytes).valid) return { names: new Set(), above: new Map(), broken: true };
    const { leaveOut, above = [] } = schema.parse(YAML.parse(bytes.toString("utf8")));
    return { names: new Set(leaveOut), above: new Map(above.map(({ name, ...choice }) => [name, choice])), broken: false };
  } catch { return { names: new Set(), above: new Map(), broken: true }; }
}

/** AMC's own rules stand in this text. A mark without its partner counts as well: then AMC cannot tell where they end. */
export function holdsAmcPart(name: string, text: string): boolean {
  try { return guardrailsPart(name, text) !== null; } catch { return true; }
}

/**
 * Writes and signs the list with one name put in or taken out. `aboveSha256`: the file lies above this folder, and this is the
 * checksum of the text that the person decided about. When the list cannot be signed, the list before stays.
 */
export function switchInstructionFile(workspace: string, name: string, counts: boolean, aboveSha256?: string): void {
  const root = realpathSync(workspace), path = join(root, FILE), now = leftOutFiles(root), before = existsSync(path) ? readFileSync(path) : null;
  const leaveOut = aboveSha256 !== undefined ? [...now.names] : [...[...now.names].filter(one => one !== name), ...(counts ? [] : [name])].sort();
  const above = [...new Map([...now.above, ...(aboveSha256 === undefined ? [] : [[name, { sha256: aboveSha256, counts }] as const])])].map(([one, choice]) => ({ name: one, ...choice }));
  const bytes = Buffer.from(YAML.stringify({ version: 1, leaveOut, ...(above.length > 0 && { above }) }));
  writeContained(root, FILE, bytes, 0o644);
  try { signFileWithAuditor(root, path, bytes); } catch (error) {
    if (before === null) rmSync(path); else writeContained(root, FILE, before, 0o644);
    throw error;
  }
}
