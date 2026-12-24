/**
 * The instruction files that an owner left out: names in `.amc/instruction-files.yaml`, signed. Without a good signature
 * nothing is left out, so nobody can take a rule away from an AI by writing this file.
 */
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { guardrailsPart } from "../../guide/guideGenerator.js";
import { signFileWithAuditor, verifySignedFileWithAuditor } from "../../org/orgSigner.js";
import { writeContained } from "../../utils/containedFs.js";

const FILE = ".amc/instruction-files.yaml";
const schema = z.strictObject({ version: z.literal(1), leaveOut: z.array(z.string().min(1).max(4_096)).max(256) });

export interface LeftOut {
  readonly names: ReadonlySet<string>;
  /** The list is there and its signature is not good, so every file counts. */
  readonly broken: boolean;
}

export function leftOutFiles(workspace: string): LeftOut {
  const path = join(workspace, FILE);
  if (!existsSync(path)) return { names: new Set(), broken: false };
  try {
    const bytes = readFileSync(path);
    if (!verifySignedFileWithAuditor(workspace, path, bytes).valid) return { names: new Set(), broken: true };
    return { names: new Set(schema.parse(YAML.parse(bytes.toString("utf8"))).leaveOut), broken: false };
  } catch { return { names: new Set(), broken: true }; }
}

/** AMC's own rules stand in this text. A mark without its partner counts as well: then AMC cannot tell where they end. */
export function holdsAmcPart(name: string, text: string): boolean {
  try { return guardrailsPart(name, text) !== null; } catch { return true; }
}

/** Writes and signs the list with one name put in or taken out. When it cannot be signed, the list before stays. */
export function switchInstructionFile(workspace: string, name: string, counts: boolean): void {
  const root = realpathSync(workspace), path = join(root, FILE), { names } = leftOutFiles(root), before = existsSync(path) ? readFileSync(path) : null;
  const bytes = Buffer.from(YAML.stringify({ version: 1, leaveOut: [...[...names].filter(one => one !== name), ...(counts ? [] : [name])].sort() }));
  writeContained(root, FILE, bytes, 0o644);
  try { signFileWithAuditor(root, path, bytes); } catch (error) {
    if (before === null) rmSync(path); else writeContained(root, FILE, before, 0o644);
    throw error;
  }
}
