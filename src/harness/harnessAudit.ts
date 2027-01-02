/**
 * HL-36: `amc harness audit`, findings about a repository's agent setup, each critical or recommended.
 *
 * It reads the instruction files at the workspace root (as HL-01 coverage loads them), the signed tools
 * policy, this machine's folder trust and whether PROGRESS.md and docs/decisions exist.
 * It changes no file in the workspace and runs no
 * check command. Exit 0 with no critical finding, 1 with any, 2 when the folder or its tools.yaml cannot be read.
 */
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { importTargets } from "../prompt/context/instructionImports.js";
import { LOCAL_OVERLAY_FILE_NAMES } from "../prompt/context/instructionPrecedence.js";
import { RULE_FOLDERS } from "../prompt/context/ruleFiles.js";
import { lookupModelPrice } from "../product/modelPricing.js";
import { safeRuleCoverage, workspaceRuleStatements } from "../rules/ruleCoverage.js";
import { loadVerifiedToolsConfigSnapshot, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import { oneLineText } from "../utils/terminalEscape.js";

type Area = "instructions" | "verification" | "scope" | "state" | "lifecycle";
type Level = "critical" | "recommended";

export interface RepositoryAudit {
  readonly schemaVersion: "amc.harness-audit/v1";
  readonly findings: readonly { readonly area: Area; readonly level: Level; readonly code: string; readonly detail: string; readonly path?: string }[];
  /** Facts that are not findings (a model AMC has no window for, coverage that could not be computed). */
  readonly notes: readonly string[];
  readonly exitCode: 0 | 1 | 2;
  /** Set with exit 2: what could not be read. */
  readonly error?: string;
}

const SCHEMA = "amc.harness-audit/v1" as const;
// ponytail: bytes / 4 is a rough English-text estimate; no shared bytes-to-tokens helper is exported (contextOptimizer's is private).
const BYTES_PER_TOKEN = 4;
const OVERLAY_LINE = "Local overlay files (such as AGENTS.local.md) are not compared with the shared instruction files.";
const text = (value: string, max = 300): string => oneLineText(value, max);
type AuditFinding = RepositoryAudit["findings"][number];
const finding = (area: Area, level: Level, code: string, detail: string, path?: string): AuditFinding =>
  ({ area, level, code, detail: text(detail), ...(path === undefined ? {} : { path: text(path, 200) }) });
const isPresent = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };
const isDirectory = (path: string): boolean => { try { return lstatSync(path).isDirectory(); } catch { return false; } };

export function instructionFindings(workspace: string, model: string | undefined, notes: string[]): AuditFinding[] {
  const { load } = workspaceRuleStatements(workspace);
  const out = load.omitted.map((file) => finding("instructions", "critical", "instruction-file-omitted",
    `${file.displayPath} is not loaded (${file.reason}: ${file.detail}); a native run does not see it.`, file.displayPath));
  // Local overlays (AGENTS.local.md and the like) are personal additions, so only the shared files are compared. A rule file holds one rule and is no copy either.
  const shared = load.included.filter((file) => ![...LOCAL_OVERLAY_FILE_NAMES, ...RULE_FOLDERS].some((name) => file.candidate.fileName === name || file.candidate.fileName.startsWith(`${name}/`)));
  // A file that holds nothing but import lines (as the loader reads them) for files it imports stands for those files.
  const onlyImports = (file: (typeof shared)[number]): boolean => file.imports.length > 0
    && file.content.split("\n").every((line) => line.trim() === "" || importTargets(line).length > 0);
  const sides = new Set(shared.filter((file) => !onlyImports(file) || !file.imports.every((one) => shared.some((other) => other.candidate.displayPath === one.displayPath)))
    .map((file) => file.content.trim()));
  if (sides.size > 1) {
    out.push(finding("instructions", "critical", "instruction-files-differ", `Loaded instruction files differ: ${shared.map((file) => file.candidate.displayPath).sort().join(", ")}. `
      + "A run reads all of them; keep one canonical AGENTS.md and have the others hold only the line @AGENTS.md, or remove them."));
  }
  const names = new Set([...load.included.map((file) => file.candidate.displayPath), ...load.omitted.map((file) => file.displayPath)]);
  if (names.has("CLAUDE.md") && !names.has("AGENTS.md")) {
    out.push(finding("instructions", "recommended", "claude-md-without-agents-md", "CLAUDE.md is here and AGENTS.md is not; AGENTS.md is the file AMC ranks highest.", "CLAUDE.md"));
  }
  if (model !== undefined) {
    const window = lookupModelPrice(model)?.contextWindow;
    if (window === undefined) notes.push(`${text(model, 80)} is not in AMC's model catalog, so instruction size was not compared with a context window.`);
    else {
      const bytes = load.included.reduce((sum, file) => sum + file.bytes + file.imports.reduce((n, one) => n + one.bytes, 0), 0);
      const tokens = Math.ceil(bytes / BYTES_PER_TOKEN);
      if (tokens > window / 4) {
        out.push(finding("instructions", "recommended", "instructions-over-quarter-window", `The loaded instruction files are ${bytes} bytes, about ${tokens} tokens `
          + `(an estimate: bytes divided by ${BYTES_PER_TOKEN}), over a quarter of ${model}'s ${window}-token context window.`));
      }
    }
  }
  return out;
}

/** The repository audit; never throws for a missing or unreadable file, which becomes a finding or exit 2. */
export function auditRepository(workspace: string, options: { readonly model?: string } = {}): RepositoryAudit {
  try { readdirSync(workspace); }
  catch { return { schemaVersion: SCHEMA, findings: [], notes: [], exitCode: 2, error: "The folder could not be read." }; }
  const tools = existsSync(toolsConfigPath(workspace)) ? loadVerifiedToolsConfigSnapshot(workspace) : null;
  if (tools !== null && (!tools.signatureValid || tools.config === null)) {
    return { schemaVersion: SCHEMA, findings: [], notes: [], exitCode: 2,
      error: `.amc/tools.yaml does not verify (${text(tools.reason ?? "unknown reason", 160)}). Sign it with amc tools sign after reviewing it, then audit again.` };
  }
  const notes: string[] = [];
  const findings = instructionFindings(workspace, options.model, notes);
  if ((tools?.config?.tools.afterEdits?.checks.length ?? 0) === 0) {
    findings.push(finding("verification", "critical", "no-signed-checks", tools === null
      ? "This folder has no signed tools policy (.amc/tools.yaml), so AMC runs no check after a turn that changes files."
      : "The signed tools policy lists no afterEdits checks, so AMC runs no check after a turn that changes files. To add some: amc tools checks suggest --write"));
  }
  const coverage = safeRuleCoverage(workspace);
  if ("error" in coverage) notes.push(`Instruction coverage could not be computed (${coverage.error}).`);
  else if (!coverage.folderTrusted) {
    findings.push(finding("scope", "recommended", "folder-not-trusted", "This folder is not trusted on this machine, so the commands in its instruction files were not checked "
      + "against the tools policy."));
  } else if (coverage.status === "assessed" && coverage.summary.notRefused > 0) {
    findings.push(finding("verification", "recommended", "rule-targets-not-refused", `${coverage.summary.notRefused} commands or hosts named in the instruction files are not refused `
      + "by the signed tools policy. See amc shield scan-config; amc rules propose prints deny patterns to review."));
  }
  if (!isPresent(join(workspace, "PROGRESS.md"))) findings.push(finding("state", "recommended", "no-progress-file", "No PROGRESS.md: nothing here says where the work stands."));
  if (!isDirectory(join(workspace, "docs", "decisions"))) findings.push(finding("lifecycle", "recommended", "no-decisions-folder", "No docs/decisions folder for decision records."));
  return { schemaVersion: SCHEMA, findings, notes, exitCode: findings.some((one) => one.level === "critical") ? 1 : 0 };
}

/** One line per finding, then the notes and a count. */
export function renderAudit(audit: RepositoryAudit): string[] {
  if (audit.error !== undefined) return [audit.error];
  const lines = audit.findings.map((one) => `${one.level.toUpperCase().padEnd(12)} ${one.area.padEnd(13)} ${one.code}: ${one.detail}`);
  const critical = audit.findings.filter((one) => one.level === "critical").length;
  return [...lines, ...audit.notes.map((note) => `Note: ${note}`), OVERLAY_LINE,
    `${critical} critical and ${audit.findings.length - critical} recommended findings. No file in the workspace was changed and no check command was run.`];
}
