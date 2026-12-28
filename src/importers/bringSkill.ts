import { lstatSync, readdirSync, type Dirent } from "node:fs";
import { basename, join } from "node:path";
import { describeUntrustedFindings } from "../shield/injection/untrustedTextScan.js";
import { lineFinder, secretRegions } from "../shield/redaction/redactSecrets.js";
import { judgeSkillFile, SKILL_CATALOG_LIMITS, type Skill } from "../skills/skillCatalog.js";
import { foundIn, sentence } from "../skills/skillDesk.js";
import { strangeToolWords } from "../skills/claudeToolNames.js";
import { scanSkill } from "../skills/skillPrompt.js";
import { readSkillFolder, SKILL_SIGNATURE_FILE, skillFilesDigest, type SkillFolderFile } from "../skills/skillTree.js";
import { keyLineOf, scanSkillFile, SKILL_FILE_FINDINGS_SHOWN } from "../skills/skillTreeScan.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { comesAlong, LINK, staysBehind, type BringSource, type Planned, type Stays } from "./bringTypes.js";

/**
 * What a copy of one skill or command would be: which bytes, which files stay behind, and what a person should know
 * first. It reads each file once. A file whose name says that it holds a key is not opened, and one that turns out to hold
 * a key is not copied. The copy waits for a person like every skill in AMC's home, so a signature stays behind too.
 */
const NAME_TAKEN = "AMC already has a skill with this name. Nothing is replaced.";

/** What stands in AMC's own folders, and what the plan adds to them. Past the limits of a catalog AMC would read none of it. */
export class HomeShelf {
  private readonly names = new Set<string>();
  private entries = 0;
  private bytes = 0;

  constructor(home: string) {
    const list = (rel: string): Dirent[] => { try { return readdirSync(join(home, rel), { withFileTypes: true }); } catch { return []; } };
    const size = (rel: string): number => { try { return lstatSync(join(home, rel), { throwIfNoEntry: false })?.size ?? 0; } catch { return 0; } };
    const command = (rel: string, name: string): void => { if (name.endsWith(".md")) this.add(name.slice(0, -3), size(rel)); else this.entries += 1; };
    for (const { name } of list("skills")) this.add(name, size(`skills/${name}/SKILL.md`));
    for (const one of list("commands")) {
      if (!one.isDirectory()) { command(`commands/${one.name}`, one.name); continue; }
      this.entries += 1;
      for (const inner of list(`commands/${one.name}`)) command(`commands/${one.name}/${inner.name}`, `${one.name}:${inner.name}`);
    }
  }

  /** Why nothing of this name and size can be added, or null. Upper and lower case are one, as on most disks. */
  refusal(name: string, bytes: number): string | null {
    if (this.names.has(name.toLowerCase())) return NAME_TAKEN;
    const { entries, totalBytes } = SKILL_CATALOG_LIMITS;
    if (this.entries + 2 <= entries && this.bytes + bytes <= totalBytes) return null;
    return `AMC's own folder is full. It takes ${entries.toLocaleString("en-US")} skills and commands, or ${totalBytes / 1024 / 1024} MB of their texts.`;
  }

  /** The skill of this name makes room for a newer version of itself. */
  without(name: string): this { this.names.delete(name.toLowerCase()); return this; }

  add(name: string, bytes: number): void {
    this.names.add(name.toLowerCase());
    this.entries += name.includes(":") ? 2 : 1;
    this.bytes += bytes;
  }
}

const INSTALLS = /\b(?:npm|pnpm|yarn|bun|pip3?|pipx|brew|apt|apt-get|cargo|go|gem)\s+(?:i|install|add)\b|\b(?:npx|uvx|bunx)\s|\bgit\s+clone\b|\b(?:curl|wget)\s+\S/i;
const PROGRAM = /\.(?:sh|bash|zsh|fish|command|py|rb|pl|php|js|mjs|cjs|ts|lua|ps1|bat|cmd|exe|jar|scpt|applescript)$/i;
const isProgram = ({ path, bytes }: SkillFolderFile): boolean => PROGRAM.test(path) || bytes.subarray(0, 2).toString("latin1") === "#!";
const names = (files: readonly SkillFolderFile[]): string => files.map(file => cleanLabel(file.path)).join(", ");

/** Where AMC sees something in a text that may be a key. A file that holds one of a known shape does not come this far. */
function mayHoldKey({ path, bytes }: SkillFolderFile): string[] {
  const text = bytes.toString("utf8"), lineOf = lineFinder(text), lines = [...new Set(secretRegions(text).map(one => lineOf(one.start)))].sort((a, b) => a - b);
  if (lines.length === 0) return [];
  const shown = lines.slice(0, SKILL_FILE_FINDINGS_SHOWN).join(", "), more = lines.length > SKILL_FILE_FINDINGS_SHOWN ? " and more" : "";
  return [`${cleanLabel(path)} may hold a key (${lines.length === 1 ? "line" : "lines"} ${shown}${more}). Read it before you copy it.`];
}

/** What to look at first, what is different in AMC, and what its scan found: said before the copy, and again when a person accepts it. */
function warningsOf(skill: Skill, main: SkillFolderFile, others: readonly SkillFolderFile[]): string[] {
  const text = main.bytes.toString("utf8"), top = text.slice(0, text.length - skill.body.length);
  const scanned = others.map(file => ({ file, scan: scanSkillFile(file.path, file.bytes) })), unread = scanned.filter(one => one.scan.kind !== "text").map(one => one.file);
  const strange = strangeToolWords(skill.disallowedTools ?? []);
  const flagged = scanSkill(skill, text), risky = scanSkillFile(main.path, main.bytes).findings;
  return [
    ...[main, ...scanned.filter(one => one.scan.kind === "text").map(one => one.file)].flatMap(mayHoldKey),
    ...(flagged === null ? [] : [`AMC's scan found ${foundIn(describeUntrustedFindings(flagged.findings))}, so no chat in the browser will use it.`]),
    ...(risky === "" ? [] : [`AMC's scan found ${foundIn(risky)}.`]),
    ...scanned.filter(one => one.scan.findings !== "").map(one => `AMC's scan found ${foundIn(one.scan.findings)} in ${cleanLabel(one.file.path)}.`),
    ...(unread.length === 0 ? [] : [`AMC cannot read this as text: ${names(unread)}. Look at it yourself before you accept the skill.`]),
    ...(INSTALLS.test(text) ? ["It asks to install or load something from the internet."] : []),
    ...(/!`[^`\n]+`/.test(skill.body) ? ["It holds a command that Claude Code runs before the AI reads the text. AMC does not run it: the AI reads the command itself."] : []),
    ...(/^hooks\s*:/m.test(top) ? ["It names hooks. AMC runs none of them."] : []),
    ...((skill.allowedTools ?? []).length === 0 ? [] : ["It names tools that may run without a question. AMC does not follow that."]),
    ...((skill.disallowedTools ?? []).length === 0 ? [] : [`It switches tools off: ${skill.disallowedTools!.map(cleanLabel).join(", ")}.${strange === null ? "" : ` ${strange}`}`])
  ];
}

const HOLDS_KEY = (line: number): string => `It holds what looks like a key (line ${line}), so AMC leaves it there.`;
/** Asked for a folder too, written with a "/" at its end: what is below a closed folder is not even listed. */
export const staysThere = (path: string): boolean => path === SKILL_SIGNATURE_FILE || basename(path) === ".DS_Store" || isClosedPath(path.endsWith("/") ? `${path}x` : path);
function whyLeft(path: string): string {
  if (path === SKILL_SIGNATURE_FILE) return "A copy waits for you, signed or not.";
  switch (basename(path).toLowerCase()) {
    case ".ds_store": return "The Mac wrote it for itself.";
    case ".git": return "Git keeps older versions in it. A copy does not need them.";
    case ".amc": return "AMC keeps its own files in a folder of this name.";
    default: return "It usually holds a key.";
  }
}

export function planSkill({ item: { name }, root, rel }: BringSource, shelf: HomeShelf): Planned {
  const folder = join(root, rel);
  if (lstatSync(folder).isSymbolicLink()) return staysBehind(LINK);
  const read = readSkillFolder(folder, staysThere);
  if ("problem" in read) return staysBehind(sentence(`it cannot be copied: ${read.problem}`));
  return planSkillFiles(name, read, shelf);
}

/** The same for files that are read already: `left` names the ones that nobody opened. */
export function planSkillFiles(name: string, read: { readonly files: readonly SkillFolderFile[]; readonly left: readonly string[] }, shelf: HomeShelf): Planned {
  const main = read.files.find(file => file.path === "SKILL.md");
  if (main === undefined) return staysBehind("AMC could not read its SKILL.md.");
  const skill = judgeSkillFile(name, "skill", join(name, "SKILL.md"), main.bytes), key = keyLineOf(main.bytes.toString("utf8"));
  if ("reason" in skill) return staysBehind(sentence(skill.reason));
  if (key !== null) return staysBehind(HOLDS_KEY(key));
  const refused = shelf.refusal(name, main.bytes.length);
  if (refused !== null) return staysBehind(refused);
  const keys = new Map(read.files.flatMap(file => { const line = file === main ? null : keyLineOf(file.bytes.toString("utf8")); return line === null ? [] : [[file, line] as const]; }));
  const files = read.files.filter(file => !keys.has(file)), others = files.filter(file => file !== main), programs = others.filter(isProgram);
  shelf.add(name, main.bytes.length);
  return comesAlong({ kind: "skill", files, digest: skillFilesDigest(files) }, {
    text: main.bytes.toString("utf8"), files: files.map(file => ({ path: file.path, bytes: file.bytes.length })), warnings: warningsOf(skill, main, others),
    changed: programs.length === 0 ? [] : programs.length === 1 ? [`It holds 1 program: ${names(programs)}. In the copy it is a plain file, and nothing starts it by itself.`]
      : [`It holds ${programs.length} programs: ${names(programs)}. In the copy they are plain files, and nothing starts them by itself.`],
    leftOut: [...read.left.map((path): Stays => ({ what: cleanLabel(path), why: whyLeft(path) })), ...[...keys].map(([file, line]): Stays => ({ what: cleanLabel(file.path), why: HOLDS_KEY(line) }))]
  });
}

export function planCommand({ item: { name }, root, rel }: BringSource, shelf: HomeShelf): Planned {
  const stat = lstatSync(join(root, rel));
  if (stat.isSymbolicLink()) return staysBehind(LINK);
  if (stat.size > SKILL_CATALOG_LIMITS.fileBytes) return staysBehind(`Its text is larger than ${SKILL_CATALOG_LIMITS.fileBytes / 1024} KiB.`);
  const bytes = readContainedOrNull(root, rel, SKILL_CATALOG_LIMITS.fileBytes);
  if (bytes === null) return staysBehind("AMC could not read it.");
  const command = judgeSkillFile(name, "command", join(root, rel), bytes), key = keyLineOf(bytes.toString("utf8"));
  if ("reason" in command) return staysBehind(sentence(command.reason));
  if (key !== null) return staysBehind(HOLDS_KEY(key));
  const refused = shelf.refusal(name, bytes.length);
  if (refused !== null) return staysBehind(refused);
  shelf.add(name, bytes.length);
  return comesAlong({ kind: "command", bytes, digest: sha256Hex(bytes) },
    { text: bytes.toString("utf8"), files: [{ path: basename(rel), bytes: bytes.length }], warnings: warningsOf(command, { path: basename(rel), bytes }, []) });
}
