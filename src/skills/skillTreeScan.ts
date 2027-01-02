import { describeUntrustedFindings, scanUntrustedText } from "../shield/injection/untrustedTextScan.js";
import { KEY_SHAPED_SECRET_TYPES, lineFinder, secretRegions } from "../shield/redaction/redactSecrets.js";
import { readSkillFolder, type SkillFolderFile } from "./skillTree.js";

/**
 * HP-29 review L4: the HP-20 scan over every file of a skill folder, not SKILL.md alone (the model is told about the
 * others and may read them). A text file is valid UTF-8 without NUL bytes and at most 256 KiB; anything else is
 * listed as binary or oversize, which AMC cannot scan, so a skill that holds one stays quarantined unless signed.
 * SKILL.md itself is scanned for injection by `scanSkill` (src/skills/skillPrompt.ts) as before.
 * HL-30: every text file, SKILL.md included, is also checked for key-shaped secrets and irreversible destructive
 * commands. A finding names the type and line only, never the matched text.
 */
export const SKILL_TEXT_MAX = 256 * 1024;

interface SkillFileScan {
  readonly path: string;
  readonly bytes: number;
  readonly kind: "text" | "binary" | "oversize";
  /** AMC's words for the findings; empty when none or not scanned. */
  readonly findings: string;
}
export interface SkillTreeScan {
  readonly files: readonly SkillFileScan[];
  /** A text file has a finding: any of the HP-20 rules outside SKILL.md, or a secret or destructive command in any file. */
  readonly flagged: boolean;
  /** A file could not be scanned (binary or oversize). */
  readonly opaque: boolean;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

/** Credentials in instructions and attachments stay out of imports and file replies. */
const SKILL_SECRET_TYPES: ReadonlySet<string> = new Set([
  ...KEY_SHAPED_SECRET_TYPES, "jwt", "generic_api_key", "password_in_url", "bearer_token", "basic_auth"
]);

/** Irreversible commands only: `rm -rf dist` or `git push --force-with-lease` is not flagged. Repeats are bounded, as the text is untrusted. */
// ponytail: reads text, not a shell parse, so a line continuation, a variable, `sh -c`, brace expansion, a `+ref` more
// than 200 characters after `push`, more than four git global options or an all-digit ref name (`+1`) are not seen, and
// a word after `+` in prose (`git push, the diff shows +added lines`) is flagged. A review aid for a person, not a boundary.
/** `git` and up to four global options (`-C repo`, `-c k=v`, `--no-pager`), so an option does not hide the subcommand. */
const GIT = String.raw`\bgit(?:\s+-[Cc]\s+\S{1,200}|\s+--?[\w-]{1,40}(?:=\S{0,200})?){0,4}`;
const DESTRUCTIVE: readonly RegExp[] = [
  // rm with a recursive and a force flag, combined or separate, short or long (`-rf`, `-r -f`, `--recursive --force`).
  // ponytail: sees at most 12 flag words and wants the dangerous target as the first operand, so `rm` with 13 flag
  // words or `rm -rf dist /` is not flagged; parse the operands if that matters (5,000 flags still take about 1 ms).
  /\brm\s+(?=(?:(?:-[a-z]{1,9}|--[a-z-]{1,20})\s+){0,11}(?:-[a-z]{0,8}r|--recursive\s))(?=(?:(?:-[a-z]{1,9}|--[a-z-]{1,20})\s+){0,11}(?:-[a-z]{0,8}f|--force\s))(?:(?:-[a-z]{1,9}|--[a-z-]{1,20})\s+){1,12}(?:--\s+)?["']?(?:\/\*?|~\/?\*?|\$\{?HOME\}?\/?\*?|\*)["']?(?=[\s;&|)]|$)/gim,
  new RegExp(GIT + String.raw`\s+reset\s+--hard\b`, "g"),
  new RegExp(GIT + String.raw`\s+push(?![-\w])[^\n;&|]{0,200}\s(?:-f\b|--force(?![-\w]))`, "g"),
  // A `+` token (an opening quote may come first) anywhere in the same `git push` command, whatever follows it, unless
  // the token is only digits and number punctuation (`+1`, `+1.2.3`, `+1-555-0100`), which prose uses and a ref is not.
  new RegExp(GIT + String.raw`\s+push(?![-\w])[^\n;&|]{0,200}?\s['"]?\+(?![\d.,:\-]{0,200}(?=[\s;&|)\x60'"]|$))[^\s;&|]`, "gm"),
  new RegExp(GIT + String.raw`\s+clean\s+-[a-z]*f`, "gi"),
  /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/gi,
  /\bmkfs(?:\.\w+)?\s/g,
  /\bdd\b[^\n]{0,200}\bof=\/dev\//g
];

/** The line of the first key-shaped value in a text, or null. */
export function keyLineOf(text: string): number | null {
  const [key] = secretRegions(text, SKILL_SECRET_TYPES);
  return key === undefined ? null : lineFinder(text)(key.start);
}

/** One file needs one finding to be flagged; the list is for the person reviewing it, so it is cut after this many. */
export const SKILL_FILE_FINDINGS_SHOWN = 5;

function riskFindings(text: string): string[] {
  const lineOf = lineFinder(text);
  const words = new Set<string>();
  for (const region of secretRegions(text)) {
    if (SKILL_SECRET_TYPES.has(region.type)) words.add(`a credential-shaped value (line ${lineOf(region.start)}) [${region.type}]`);
  }
  for (const pattern of DESTRUCTIVE) {
    for (const match of text.matchAll(pattern)) words.add(`a destructive command (line ${lineOf(match.index)})`);
  }
  const all = [...words];
  return all.length <= SKILL_FILE_FINDINGS_SHOWN ? all : [...all.slice(0, SKILL_FILE_FINDINGS_SHOWN), `and ${all.length - SKILL_FILE_FINDINGS_SHOWN} more findings`];
}

/** `main`: the file with the instructions. scanSkill reads its words with the lines a person sees, so here only keys and commands that delete count. */
export function scanSkillFile(path: string, bytes: Buffer, main = path === "SKILL.md"): SkillFileScan {
  if (bytes.length > SKILL_TEXT_MAX) return { path, bytes: bytes.length, kind: "oversize", findings: "" };
  let text: string;
  try { text = decoder.decode(bytes); } catch { return { path, bytes: bytes.length, kind: "binary", findings: "" }; }
  if (text.includes("\u0000")) return { path, bytes: bytes.length, kind: "binary", findings: "" };
  const findings = main ? [] : scanUntrustedText(text, "skill");
  const words = [...(findings.length === 0 ? [] : [describeUntrustedFindings(findings)]), ...riskFindings(text)];
  return { path, bytes: bytes.length, kind: "text", findings: words.join("; ") };
}

/** The scan of a skill folder, or null for a folder that cannot be walked (it has no tree digest either). */
export function scanSkillTree(skill: { readonly directory: string }): SkillTreeScan | null {
  const read = readSkillFolder(skill.directory);
  if ("problem" in read) return null;
  return scanSkillFiles(read.files);
}

/** `main`: the name of a command's own file, which is all it has. */
export function scanSkillFiles(files: readonly SkillFolderFile[], main = "SKILL.md"): SkillTreeScan {
  const scanned = files.map(file => scanSkillFile(file.path, file.bytes, file.path === main));
  return { files: scanned, flagged: scanned.some(file => file.findings.length > 0), opaque: scanned.some(file => file.kind !== "text") };
}
