import { describeUntrustedFindings, scanUntrustedText } from "../shield/injection/untrustedTextScan.js";
import { readSkillFiles } from "./skillTree.js";

/**
 * HP-29 review L4: the HP-20 scan over every file of a skill folder, not SKILL.md alone (the model is told it may
 * `fs.read` the files beside it). A text file is valid UTF-8 without NUL bytes and at most 256 KiB; anything else is
 * listed as binary or oversize, which AMC cannot scan, so a skill that holds one stays quarantined unless signed.
 * SKILL.md itself is scanned by `scanSkill` (src/skills/skillPrompt.ts) as before.
 */
const TEXT_MAX = 256 * 1024;

export interface SkillFileScan {
  readonly path: string;
  readonly bytes: number;
  readonly kind: "text" | "binary" | "oversize";
  /** AMC's words for the findings; empty when none or not scanned. */
  readonly findings: string;
}
export interface SkillTreeScan {
  readonly files: readonly SkillFileScan[];
  /** A text file other than SKILL.md has a finding. */
  readonly flagged: boolean;
  /** A file could not be scanned (binary or oversize). */
  readonly opaque: boolean;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

function scanFile(path: string, bytes: Buffer): SkillFileScan {
  if (bytes.length > TEXT_MAX) return { path, bytes: bytes.length, kind: "oversize", findings: "" };
  let text: string;
  try { text = decoder.decode(bytes); } catch { return { path, bytes: bytes.length, kind: "binary", findings: "" }; }
  if (text.includes("\u0000")) return { path, bytes: bytes.length, kind: "binary", findings: "" };
  const findings = path === "SKILL.md" ? [] : scanUntrustedText(text, "skill");
  return { path, bytes: bytes.length, kind: "text", findings: findings.length === 0 ? "" : describeUntrustedFindings(findings) };
}

/** The scan of a skill folder, or null for a command file or a folder that cannot be walked (it has no tree digest either). */
export function scanSkillTree(skill: { readonly directory?: string }): SkillTreeScan | null {
  if (skill.directory === undefined) return null;
  const files = readSkillFiles(skill.directory);
  if (files === null) return null;
  const scanned = files.map(file => scanFile(file.path, file.bytes));
  return { files: scanned, flagged: scanned.some(file => file.findings.length > 0), opaque: scanned.some(file => file.kind !== "text") };
}
