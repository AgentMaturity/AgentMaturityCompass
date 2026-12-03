/**
 * HL-01: for each security rule in the instruction files at the workspace root (AGENTS.md, AMC.md, CLAUDE.md, GEMINI.md,
 * .cursorrules, their local overlays and their `@path` imports: the ones a native run loads before it touches a
 * subfolder), whether a control in the signed tools policy refuses what it forbids (`backed`), whether AMC cannot
 * observe what it depends on (`not_checkable`), or whether it is only text the model may ignore (`advisory`).
 * Instruction files in subfolders, which a native run loads when it touches a path there, are not read. Read only: no
 * trust, consent or evidence is written.
 */
import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import { loadNativeCommandHooks, commandHookMatches } from "../extensions/nativeCommandHookConfig.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { nativeShellSandboxPolicy } from "../sandbox/nativeSandboxPolicy.js";
import { folderContentVerdict } from "../security/workspaceTrust.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { sha256Hex } from "../utils/hash.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { redacted, ruleTargetEvaluator, shownSpan, type ControlReading, type RuleControl, type ShellReading } from "./ruleControls.js";
import { readRuleStatements, type RuleFamily, type RuleShape, type RuleStatement } from "./ruleSegments.js";

type RuleState = "backed" | "advisory" | "not_checkable";
type RuleReason = "cannot_see" | "check_could_be_written" | "needs_judgment";

interface CoverageRule {
  readonly id: string; readonly file: string; readonly line: number; readonly text: string; readonly family: RuleFamily;
  readonly ruleWord?: string; readonly shape?: RuleShape; readonly conditional?: boolean;
  readonly state?: RuleState; readonly reason?: RuleReason;
  readonly controls: readonly RuleControl[]; readonly gaps: readonly string[]; readonly notes: readonly string[];
}

interface RuleCoverageSummary {
  readonly securityRules: number; readonly backed: number; readonly backedByBlanketControl: number; readonly advisory: number;
  readonly advisoryByReason: { readonly check_could_be_written: number; readonly needs_judgment: number };
  readonly notCheckable: number; readonly share: { readonly backed: number; readonly of: number } | null; readonly otherRuleStatements: number;
}

export interface RuleCoverage {
  readonly schemaVersion: "amc.rule-coverage/v1";
  readonly status: "assessed" | "not_assessed";
  readonly notAssessedReason?: string;
  readonly folderTrusted: boolean;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  /** Files the loader left out (over its size cap, unreadable): a native run does not load them either. */
  readonly omitted: readonly { readonly path: string; readonly reason: string }[];
  readonly rules: readonly CoverageRule[];
  readonly summary: RuleCoverageSummary;
}

export interface RuleCoverageOptions {
  /** The shell's reach; defaults to this machine's decision without any per-run opt-in and the signed sandbox. */
  readonly shell?: (workspace: string) => ShellReading | null;
  readonly env?: NodeJS.ProcessEnv;
  /** HL-03: a tools config to judge in place of the signed one; used only after the signed file has verified. */
  readonly candidateConfig?: ToolsConfig;
}

const TEXT_CAP = 240;
const HOOK_EVENTS = new Set(["PreToolUse", "PermissionRequest"]);
const ONLY_NOTE = "Rules with the word \"only\" are not evaluated in this version.";
const NOT_PART = "Approval mode, per-run flags and machine-level policy are not part of this report. A tool from an MCP server or an extension counts as able to do what a rule forbids. "
  + "A run in Code Mode (`amc agent-loop run --tool-mode code`, or a signed preset in `.amc/agents.yaml` with `toolMode: code` chosen with `--preset`) "
  + "is not covered: its program can start programs and open connections without a tool call.";
const LEGEND = "BACKED means the exact command or host written in the rule is refused by every listed tool that takes it; "
  + "variants, subdomains and a program started by an allowed command are not checked. "
  + "A rule is read only in a form such as \"Never run `command`.\" or \"Never connect to `https://host`.\", with the verb directly after the rule word and the code span directly after the verb.";

export const NOT_TRUSTED_LINE = "This folder is not trusted on this machine, so a native run loads none of these files here.";
export { LEGEND };

/** The shell decision with no per-run opt-in, and the egress list of the sandbox the signed policy grants it; null when it cannot be read. */
function machineShell(workspace: string): ShellReading | null {
  const readiness = nativeShellReadiness(workspace);
  if (readiness.decision !== "confined") return { decision: readiness.decision, allowHosts: [] };
  // A policy the shell cannot start under is read as unknown (the caller catches the throw), never as a refusal.
  return { decision: "confined", allowHosts: nativeShellSandboxPolicy(workspace, 1_000).allowHosts ?? [] };
}

/** A secret in the rule text is replaced before it is stored or shown; HTML comment marks and the pipes at the start and end of a table row are dropped; then capped. */
const shownText = (text: string): string =>
  redacted(text.replace(/<!--|-->/g, "").replace(/^[ \t]{0,64}\|{1,8}|\|{1,8}[ \t]{0,64}$/g, "").trim()).slice(0, TEXT_CAP);
export const ruleId = (rule: RuleStatement): string => `r_${sha256Hex(`${rule.file}\n${rule.text.replace(/\s+/g, " ").trim()}`).slice(0, 12)}`;
const isSecurity = (rule: RuleStatement): boolean => rule.family !== "other" || rule.shape !== "none";

function hookNotes(workspace: string, env: NodeJS.ProcessEnv | undefined): (tools: readonly string[]) => string[] {
  const load = loadNativeCommandHooks(workspace, env === undefined ? {} : { env });
  const handlers = load.status === "trusted" ? load.handlers.filter(handler => HOOK_EVENTS.has(handler.event)) : [];
  return tools => [...new Set(tools)].filter(tool => handlers.some(handler => commandHookMatches(handler.matcher ?? "", tool)))
    .map(tool => `A hook on ${tool} may also apply. It was not evaluated; test it with \`amc native-extension hooks test --cases\`.`);
}

function assess(rule: RuleStatement, evaluate: (kind: Exclude<RuleShape, "none">, targets: readonly string[]) => ControlReading,
  hooks: (tools: readonly string[]) => string[]): Omit<CoverageRule, "id" | "file" | "line" | "text" | "family"> {
  const kind = rule.shape !== "none" ? rule.shape : rule.conditional ? rule.targetKind : "none";
  const reading = kind === "none" ? null : evaluate(kind, rule.targets);
  const notes = [...(reading?.notes ?? [])];
  const backed = rule.shape !== "none" && !rule.conditional && reading !== null && reading.refusedByAll;
  if (!backed && rule.conditional && reading?.refusedByAll === true) {
    notes.push(`This workspace refuses ${rule.targets.map(shownSpan).join(", ")} outright. The rule's condition is not checked.`);
  }
  if (rule.ruleWord === "only") notes.push(ONLY_NOTE);
  notes.push(...hooks((reading?.controls ?? []).map(control => control.tool)));
  // A path rule is advisory, a check could be written, whatever else it says: path rules are not evaluated in this version.
  const pathRule = rule.shape === "path_write" || rule.shape === "path_read";
  const cannotSee = rule.cannotSee && !pathRule;
  const state: RuleState = backed ? "backed" : cannotSee ? "not_checkable" : "advisory";
  const reason: RuleReason | undefined = backed ? undefined : cannotSee ? "cannot_see"
    : rule.shape !== "none" || (rule.family === "secrets" && rule.writtenSecret) || rule.codeConstruct ? "check_could_be_written" : "needs_judgment";
  return { ruleWord: rule.ruleWord, shape: rule.shape, conditional: rule.conditional, state, ...(reason === undefined ? {} : { reason }),
    controls: reading?.controls ?? [], gaps: backed ? [] : reading?.gaps ?? [], notes };
}

function summarise(rules: readonly CoverageRule[], other: number, blanket: number): RuleCoverageSummary {
  const count = (test: (rule: CoverageRule) => boolean): number => rules.filter(test).length;
  const backed = count(rule => rule.state === "backed"), advisory = count(rule => rule.state === "advisory");
  return { securityRules: rules.length, backed, backedByBlanketControl: blanket, advisory,
    advisoryByReason: { check_could_be_written: count(rule => rule.state === "advisory" && rule.reason === "check_could_be_written"),
      needs_judgment: count(rule => rule.state === "advisory" && rule.reason === "needs_judgment") },
    notCheckable: count(rule => rule.state === "not_checkable"), share: backed + advisory === 0 ? null : { backed, of: backed + advisory },
    otherRuleStatements: other };
}

/** The instruction files at the workspace root, with their imports, and every rule statement in them in file and line order. */
export function workspaceRuleStatements(workspace: string) {
  const load = loadInstructionFiles({ workspace, workspaceOnly: true });
  const sources = load.included.flatMap(file => [{ path: file.candidate.displayPath, sha256: file.sha256, content: file.content },
    ...file.imports.map(one => ({ path: one.displayPath, sha256: one.sha256, content: one.content }))]);
  const statements = sources.flatMap(source => readRuleStatements(source.path.replaceAll("\\", "/"), source.content))
    .sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  return { load, sources, statements };
}

/** The rule coverage of a workspace's instruction files against its signed tools policy. */
export function buildRuleCoverage(workspace: string, options: RuleCoverageOptions = {}): RuleCoverage {
  const folderTrusted = folderContentVerdict(workspace, options.env === undefined ? {} : { env: options.env }).loaded;
  const { load, sources, statements } = workspaceRuleStatements(workspace);
  const security = statements.filter(isSecurity), other = statements.length - security.length;
  const base = { schemaVersion: "amc.rule-coverage/v1" as const, folderTrusted, files: sources.map(({ path, sha256 }) => ({ path: path.replaceAll("\\", "/"), sha256 })),
    omitted: load.omitted.map(one => ({ path: one.displayPath.replaceAll("\\", "/"), reason: one.reason })) };
  const listed = (rule: RuleStatement) => ({ id: ruleId(rule), file: rule.file, line: rule.line, text: shownText(rule.text), family: rule.family });
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  if (!snapshot.signatureValid || snapshot.config === null) {
    const rules = security.map(rule => ({ ...listed(rule), controls: [], gaps: [], notes: [] }));
    // The rules carry no state, so every state count is zero and the share is null; the number of security rules is true.
    return { ...base, status: "not_assessed", notAssessedReason: snapshot.reason ?? "the tools policy could not be verified", rules, summary: summarise(rules, other, 0) };
  }
  const config: ToolsConfig = options.candidateConfig ?? snapshot.config;
  let shell: ShellReading | null | undefined;
  const readShell = (): ShellReading | null => {
    if (shell === undefined) { try { shell = (options.shell ?? machineShell)(workspace); } catch { shell = null; } }
    return shell;
  };
  const hooks = hookNotes(workspace, options.env);
  const evaluate = ruleTargetEvaluator({ config, shell: readShell });
  let blanket = 0;
  const rules = security.map(rule => {
    let reading: ControlReading | null = null;
    const assessed = assess(rule, (kind, targets) => (reading = evaluate(kind, targets)), hooks);
    if (assessed.state === "backed" && (reading as ControlReading | null)?.allBlanket === true) blanket += 1;
    return { ...listed(rule), ...assessed };
  });
  return { ...base, status: "assessed", rules, summary: summarise(rules, other, blanket) };
}

/** Rule coverage, or why it could not be computed; never throws, so a command's own result and exit code stand. */
export function safeRuleCoverage(workspace: string): RuleCoverage | { readonly error: string } {
  try { return buildRuleCoverage(workspace); }
  catch (error) { return { error: escapeTerminalControls((error instanceof Error ? error.message : String(error)).slice(0, 200)) }; }
}

const line = (text: string, max = 300): string => escapeTerminalControls(text.replace(/[\r\n]+/g, " ").slice(0, max));
const STATE_LABEL: Readonly<Record<RuleState, string>> = { backed: "BACKED", advisory: "ADVISORY", not_checkable: "NOT CHECKABLE" };
const REASON_TEXT: Readonly<Record<RuleReason, string>> = { cannot_see: "depends on something AMC cannot observe",
  check_could_be_written: "no control backs it; a check could be written", needs_judgment: "no control backs it; it needs judgment" };

function summarySentence(summary: RuleCoverageSummary): string {
  const of = summary.backed + summary.advisory;
  return `${summary.backed} of ${of} security rules are backed by a control (${summary.backedByBlanketControl} by a blanket control), ${summary.advisory} are advisory, `
    + `${summary.notCheckable} are not checkable and are not counted. ${summary.otherRuleStatements} other rule statements were not assessed. `
    + "Rules without a rule word (must, never, only, do not, ask before, always) are not seen. This share is not comparable to published studies.";
}

/** The "Rules in instruction files" section of `amc shield scan-config`. */
export function renderRuleCoverage(coverage: RuleCoverage | { readonly error: string }): string[] {
  const out = ["", "Rules in instruction files"];
  if ("error" in coverage) return [...out, `  Rule coverage could not be computed: ${line(coverage.error, 200)}`];
  if (!coverage.folderTrusted) out.push(`  ${NOT_TRUSTED_LINE}`);
  for (const file of coverage.omitted) out.push(`  Not read: ${line(file.path, 200)} (${line(file.reason, 40)}). A native run does not load it either.`);
  if (coverage.status === "not_assessed") out.push(`  Not assessed: ${line(coverage.notAssessedReason ?? "", 160)}. Rules are listed without a state; sign the tools policy (amc tools sign) to assess them.`);
  else out.push(`  ${LEGEND}`);
  for (const rule of coverage.rules) {
    out.push(`  ${rule.state === undefined ? "LISTED" : STATE_LABEL[rule.state]}  ${line(`${rule.file}:${rule.line}`, 200)}  ${line(rule.text, 160)}`);
    const what = rule.state === "backed" ? rule.controls.filter(control => control.verdict !== "allows").map(control => control.detail).join("; ")
      : [...rule.gaps, ...(rule.reason === undefined ? [] : [REASON_TEXT[rule.reason]])].join("; ");
    const detail = [what, ...rule.notes].filter(part => part !== "").join(" ");
    if (detail !== "") out.push(`      ${line(detail)}`);
  }
  if (coverage.status === "assessed") out.push(`  ${summarySentence(coverage.summary)}`);
  else out.push(`  ${coverage.summary.securityRules} security rules and ${coverage.summary.otherRuleStatements} other rule statements were found and not assessed.`);
  return [...out, `  ${NOT_PART}`];
}

/** One line for `amc harness show`. */
export function ruleCoverageHarnessLine(coverage: Pick<RuleCoverage, "status" | "notAssessedReason" | "summary"> | { readonly error: string }): string {
  if ("error" in coverage) return `could not be computed (${line(coverage.error, 120)})`;
  const s = coverage.summary;
  if (coverage.status === "not_assessed") return `not assessed (${line(coverage.notAssessedReason ?? "", 120)}); ${s.securityRules} security rules`;
  return `${s.backed} of ${s.backed + s.advisory} security rules backed by a control (${s.backedByBlanketControl} blanket), ${s.advisory} advisory, `
    + `${s.notCheckable} not checkable; ${s.otherRuleStatements} other rule statements (shown, not part of the record)`;
}
