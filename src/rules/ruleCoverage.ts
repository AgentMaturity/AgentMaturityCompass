/**
 * HL-01: the commands and hosts AMC reads from code spans in the instruction files at the workspace root (AGENTS.md,
 * AMC.md, CLAUDE.md, GEMINI.md, .cursorrules, their local overlays and their `@path` imports: the ones a native run
 * loads before it touches a subfolder), each checked against the signed tools policy: refused by every listed tool that
 * takes it, or not. AMC does not understand the sentences around the spans, and nothing here says what a sentence
 * means; ruleSegments.ts says which spans are read. Instruction files in subfolders are not read. Read only: no trust,
 * consent or evidence is written.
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
import { cut, redacted, ruleTargetEvaluator, shownSpan, storedTarget, type ControlReading, type RuleControl, type ShellReading } from "./ruleControls.js";
import { PROHIBITIONS, readRuleStatements, type RuleShape, type RuleStatement } from "./ruleSegments.js";

type TargetKind = Extract<RuleShape, "command" | "host">;
type NotCheckedReason = "no_target" | "not_prohibition" | "path" | "condition";

/** One command or host read from a code span, judged against the signed tools policy by HL-01's evaluator. */
interface TargetCheck {
  readonly kind: TargetKind;
  /** What was judged: the command line, or the host name (not the URL), with secrets replaced; over 4,096 characters, the first 4,096 and `cutAt`. */
  readonly target: string;
  readonly cutAt?: 4096;
  /** Every listed tool that takes it refuses it (the evaluator's `refusedByAll` for this one target). */
  readonly refused: boolean;
  readonly blanketOnly: boolean;
  readonly controls: readonly RuleControl[];
  readonly gaps: readonly string[];
}

/** A listed sentence. `check` is absent when the tools policy was not assessed. */
interface CoverageRule {
  readonly id: string; readonly file: string; readonly line: number; readonly text: string;
  readonly check?: "checked" | "not_checked"; readonly notChecked?: NotCheckedReason;
  readonly targets: readonly TargetCheck[];
  /** One of the reader's CANNOT_SEE patterns matched the sentence (production, once, approved by...): it changes no check. */
  readonly setAsideWord?: true;
  readonly notes: readonly string[];
}

interface RuleCoverageSummary {
  readonly listed: number; readonly checked: number;
  readonly targets: number; readonly refused: number; readonly refusedOnlyByBlanket: number; readonly notRefused: number;
  readonly notChecked: Readonly<Record<NotCheckedReason, number>>; readonly other: number;
}

export interface RuleCoverage {
  readonly schemaVersion: "amc.rule-targets/v1";
  readonly status: "assessed" | "not_assessed";
  readonly notAssessedReason?: string;
  readonly folderTrusted: boolean;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  /** Files the loader left out (over its size cap, unreadable): a native run does not load them either. */
  readonly omitted: readonly { readonly path: string; readonly reason: string }[];
  readonly sentences: readonly CoverageRule[];
  readonly summary: RuleCoverageSummary;
}

export interface RuleCoverageOptions {
  /** The shell's reach; defaults to this machine's decision without any per-run opt-in and the signed sandbox. */
  readonly shell?: (workspace: string) => ShellReading | null;
  readonly env?: NodeJS.ProcessEnv;
  /** HL-03: the config `amc rules propose` just verified, judged instead of reading the file again; used only after the signed file has verified. */
  readonly candidateConfig?: ToolsConfig;
}

const TEXT_CAP = 240;
const HOOK_EVENTS = new Set(["PreToolUse", "PermissionRequest"]);
const SET_ASIDE_NOTE = "The sentence holds one of these words or phrases, also as part of a longer token (such as \"live-reload\"): production, prod, staging, live, once, "
  + "approved by, from the customer, from a user, third-party data. AMC does not read what it means. amc rules propose proposes nothing for this sentence, and a run compares no call with it.";
const NOT_PART = "Approval mode, per-run flags and machine-level policy are not part of this report. A tool from an MCP server or an extension counts as able to run a command or reach a host. "
  + "A run in Code Mode (`amc agent-loop run --tool-mode code`, or a signed preset in `.amc/agents.yaml` with `toolMode: code` chosen with `--preset`) "
  + "is not checked: its program can start programs and open connections without a tool call.";
const LEGEND = "AMC does not understand these sentences. It reads a command or a host only from a code span in a form such as \"Never run `command`.\" or \"Never connect to `https://host`.\", "
  + "with nothing but the verb between the rule word and the span (emphasis marks may close the rule word, and \"to\" or \"from\" may stand before a host), and checks that exact command or host against the signed tools policy. "
  + "REFUSED means every listed tool that takes it refuses it; variants, subdomains and a program started by an allowed command are not checked. A line says nothing about what its sentence means.";
const NO_LINE = "AMC prints no REFUSED or NOT REFUSED line for such a sentence";
const NOT_CHECKED_TEXT: Readonly<Record<NotCheckedReason, string>> = {
  path: "AMC read a path from this sentence; paths are not checked in this version",
  not_prohibition: `the first rule word AMC found in this sentence is not never, do not, don't, must not or mustn't; ${NO_LINE}`,
  no_target: "AMC read no command or host from this sentence",
  condition: `the sentence holds one of the words unless, except, until, before, after, without, when, if, while, also as part of a longer token (such as WHEN-42); ${NO_LINE}` };
const RULE_WORDS = "must, must not, mustn't, never, only, do not, don't, ask before, always";

export const NOT_TRUSTED_LINE = "This folder is not trusted on this machine, so a native run loads none of these files here.";
export { LEGEND };

/** The shell decision with no per-run opt-in, and the egress list of the sandbox the signed policy grants it; null when it cannot be read. */
function machineShell(workspace: string): ShellReading | null {
  const readiness = nativeShellReadiness(workspace);
  if (readiness.decision !== "confined") return { decision: readiness.decision, allowHosts: [] };
  // A policy the shell cannot start under is read as unknown (the caller catches the throw), never as a refusal.
  return { decision: "confined", allowHosts: nativeShellSandboxPolicy(workspace, 1_000).allowHosts ?? [] };
}

/** A secret in the sentence text is replaced before it is stored or shown; HTML comment marks and the pipes at the start and end of a table row are dropped; then cut with a mark. */
const shownText = (text: string): string =>
  cut(redacted(text.replace(/<!--|-->/g, "").replace(/^[ \t]{0,64}\|{1,8}|\|{1,8}[ \t]{0,64}$/g, "").trim()), TEXT_CAP);
export const ruleId = (rule: RuleStatement): string => `r_${sha256Hex(`${rule.file}\n${rule.text.replace(/\s+/g, " ").trim()}`).slice(0, 12)}`;
const isSecurity = (rule: RuleStatement): boolean => rule.family !== "other" || rule.shape !== "none";

function hookNotes(workspace: string, env: NodeJS.ProcessEnv | undefined): (tools: readonly string[]) => string[] {
  const load = loadNativeCommandHooks(workspace, env === undefined ? {} : { env });
  const handlers = load.status === "trusted" ? load.handlers.filter(handler => HOOK_EVENTS.has(handler.event)) : [];
  return tools => [...new Set(tools)].filter(tool => handlers.some(handler => commandHookMatches(handler.matcher ?? "", tool)))
    .map(tool => `A hook on ${tool} may also apply. It was not evaluated; test it with \`amc native-extension hooks test --cases\`.`);
}

type Evaluate = (kind: TargetKind, targets: readonly string[]) => ControlReading;

/** Each command or host read from the sentence, judged one at a time, and the evaluator's notes. */
function judged(kind: TargetKind, targets: readonly string[], evaluate: Evaluate): { checks: TargetCheck[]; notes: string[] } {
  const readings = targets.map(target => [target, evaluate(kind, [target])] as const);
  return { notes: [...new Set(readings.flatMap(([, reading]) => reading.notes))],
    checks: readings.map(([target, reading]) => ({ kind, ...storedTarget(target), refused: reading.refusedByAll,
      blanketOnly: reading.refusedByAll && reading.allBlanket, controls: reading.controls, gaps: reading.refusedByAll ? [] : reading.gaps })) };
}

function assess(rule: RuleStatement, evaluate: Evaluate, hooks: (tools: readonly string[]) => string[]): Omit<CoverageRule, "id" | "file" | "line" | "text"> {
  const kind = rule.shape !== "none" ? rule.shape : rule.conditional ? rule.targetKind : "none";
  const setAside = rule.cannotSee ? { setAsideWord: true as const } : {};
  if (kind === "path_write" || kind === "path_read") return { check: "not_checked", notChecked: "path", targets: [], ...setAside, notes: [] };
  if (kind === "none") {
    return { check: "not_checked", notChecked: PROHIBITIONS.has(rule.ruleWord) ? "no_target" : "not_prohibition", targets: [], ...setAside, notes: [] };
  }
  const { checks, notes: readingNotes } = judged(kind, rule.targets, evaluate);
  if (rule.conditional) {
    // A target the workspace refuses outright is refused whatever the condition says: that much is a fact about the target.
    const outright = checks.filter(check => check.refused);
    return { check: "not_checked", notChecked: "condition", targets: [], ...setAside,
      notes: [...outright.map(check => `This workspace refuses ${shownSpan(check.target, check.cutAt)} outright.`), ...(outright.length > 0 ? readingNotes : [])] };
  }
  return { check: "checked", targets: checks, ...setAside,
    notes: [...readingNotes, ...(rule.cannotSee ? [SET_ASIDE_NOTE] : []), ...hooks(checks.flatMap(check => check.controls.map(control => control.tool)))] };
}

function summarise(rules: readonly CoverageRule[], other: number): RuleCoverageSummary {
  const targets = rules.filter(rule => rule.check === "checked").flatMap(rule => rule.targets);
  const reason = (why: NotCheckedReason): number => rules.filter(rule => rule.notChecked === why).length;
  return { listed: rules.length, checked: rules.filter(rule => rule.check === "checked").length, targets: targets.length,
    refused: targets.filter(target => target.refused).length, refusedOnlyByBlanket: targets.filter(target => target.blanketOnly).length,
    notRefused: targets.filter(target => !target.refused).length,
    notChecked: { no_target: reason("no_target"), not_prohibition: reason("not_prohibition"), path: reason("path"), condition: reason("condition") }, other };
}

/** The instruction files at the workspace root, with their imports, and every sentence with a rule word in them, in file and line order. */
export function workspaceRuleStatements(workspace: string) {
  const load = loadInstructionFiles({ workspace, workspaceOnly: true });
  const sources = load.included.flatMap(file => [{ path: file.candidate.displayPath, sha256: file.sha256, content: file.content },
    ...file.imports.map(one => ({ path: one.displayPath, sha256: one.sha256, content: one.content }))]);
  const statements = sources.flatMap(source => readRuleStatements(source.path.replaceAll("\\", "/"), source.content))
    .sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  return { load, sources, statements };
}

/** The commands and hosts read from a workspace's instruction files, each checked against its signed tools policy. */
export function buildRuleCoverage(workspace: string, options: RuleCoverageOptions = {}): RuleCoverage {
  const folderTrusted = folderContentVerdict(workspace, options.env === undefined ? {} : { env: options.env }).loaded;
  const { load, sources, statements } = workspaceRuleStatements(workspace);
  const security = statements.filter(isSecurity), other = statements.length - security.length;
  const base = { schemaVersion: "amc.rule-targets/v1" as const, folderTrusted, files: sources.map(({ path, sha256 }) => ({ path: path.replaceAll("\\", "/"), sha256 })),
    omitted: load.omitted.map(one => ({ path: one.displayPath.replaceAll("\\", "/"), reason: one.reason })) };
  const listed = (rule: RuleStatement) => ({ id: ruleId(rule), file: rule.file, line: rule.line, text: shownText(rule.text) });
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  if (!snapshot.signatureValid || snapshot.config === null) {
    const sentences = security.map(rule => ({ ...listed(rule), targets: [], notes: [] }));
    return { ...base, status: "not_assessed", notAssessedReason: snapshot.reason ?? "the tools policy could not be verified", sentences, summary: summarise(sentences, other) };
  }
  const config: ToolsConfig = options.candidateConfig ?? snapshot.config;
  let shell: ShellReading | null | undefined;
  const readShell = (): ShellReading | null => {
    if (shell === undefined) { try { shell = (options.shell ?? machineShell)(workspace); } catch { shell = null; } }
    return shell;
  };
  const hooks = hookNotes(workspace, options.env);
  const evaluate = ruleTargetEvaluator({ config, shell: readShell });
  const sentences = security.map(rule => ({ ...listed(rule), ...assess(rule, evaluate, hooks) }));
  return { ...base, status: "assessed", sentences, summary: summarise(sentences, other) };
}

/** The checked commands and hosts, or why they could not be computed; never throws, so a command's own result and exit code stand. */
export function safeRuleCoverage(workspace: string): RuleCoverage | { readonly error: string } {
  try { return buildRuleCoverage(workspace); }
  catch (error) { return { error: escapeTerminalControls((error instanceof Error ? error.message : String(error)).slice(0, 200)) }; }
}

const line = (text: string, max = 300): string => escapeTerminalControls(cut(text.replace(/[\r\n]+/g, " "), max));

/** The line for a file the loader left out, shared by this section and `amc rules propose`. */
export const notReadLine = (file: { readonly path: string; readonly reason: string }): string =>
  `Not read: ${line(file.path, 200)} (${line(file.reason, 40)}). A native run does not load it either.`;

/** One printed line per target: REFUSED with the refusing tools' details, or NOT REFUSED with the tools that can still take it. */
function targetLine(target: TargetCheck): string {
  const details = target.refused ? target.controls.filter(control => control.verdict !== "allows").map(control => control.detail) : target.gaps;
  return `${(target.refused ? "REFUSED" : "NOT REFUSED").padEnd(12)} ${target.kind} ${shownSpan(target.target, target.cutAt)}${target.blanketOnly ? ", only by a blanket control" : ""}`
    + `${details.length === 0 ? "" : `: ${details.join("; ")}`}`;
}

function summarySentence(summary: RuleCoverageSummary): string {
  const n = summary.notChecked, notChecked = n.no_target + n.not_prohibition + n.path + n.condition;
  return `AMC checked ${summary.targets} commands and hosts read from ${summary.checked} of ${summary.listed} listed sentences: `
    + `${summary.refused} are refused by every listed tool that takes them (${summary.refusedOnlyByBlanket} only by a blanket control), ${summary.notRefused} are not. `
    + `${notChecked} sentences were not checked (${n.no_target} with no command or host read, ${n.not_prohibition} whose first rule word is not never, do not, don't, must not or mustn't, `
    + `${n.condition} with one of the condition words, ${n.path} with a path). `
    + `${summary.other} other sentences with a rule word are not listed. Sentences without one of the rule words (${RULE_WORDS}) are not seen.`;
}

/** The "Commands and hosts in instruction files" section of `amc shield scan-config`. */
export function renderRuleCoverage(coverage: RuleCoverage | { readonly error: string }): string[] {
  const out = ["", "Commands and hosts in instruction files"];
  if ("error" in coverage) return [...out, `  The instruction files could not be read: ${line(coverage.error, 200)}`];
  if (!coverage.folderTrusted) out.push(`  ${NOT_TRUSTED_LINE}`);
  for (const file of coverage.omitted) out.push(`  ${notReadLine(file)}`);
  if (coverage.status === "not_assessed") out.push(`  Not assessed: ${line(coverage.notAssessedReason ?? "", 160)}. Sentences are listed and nothing is checked; sign the tools policy (amc tools sign) to check them.`);
  else out.push(`  ${LEGEND}`);
  for (const rule of coverage.sentences) {
    out.push(`  ${line(`${rule.file}:${rule.line}`, 200)}  ${line(rule.text, 160)}`);
    for (const target of rule.targets) out.push(`      ${line(targetLine(target))}`);
    if (rule.notChecked !== undefined) out.push(`      ${"NOT CHECKED".padEnd(12)} ${NOT_CHECKED_TEXT[rule.notChecked]}`);
    // ponytail: 400 characters a note holds the set-aside note and a cut span; a longer note is cut with the mark.
    for (const note of rule.notes) out.push(`      ${line(note, 400)}`);
  }
  if (coverage.status === "assessed") out.push(`  ${summarySentence(coverage.summary)}`);
  else out.push(`  ${coverage.summary.listed} listed sentences and ${coverage.summary.other} other sentences with a rule word were found; nothing was checked.`);
  return [...out, `  ${NOT_PART}`];
}

/** One line for `amc harness show`. */
export function ruleCoverageHarnessLine(coverage: Pick<RuleCoverage, "status" | "notAssessedReason" | "summary"> | { readonly error: string }): string {
  if ("error" in coverage) return `could not be computed (${line(coverage.error, 120)})`;
  const s = coverage.summary;
  if (coverage.status === "not_assessed") return `not assessed (${line(coverage.notAssessedReason ?? "", 120)}); ${s.listed} listed sentences`;
  return `${s.targets} commands and hosts checked from ${s.checked} of ${s.listed} listed sentences: ${s.refused} refused (${s.refusedOnlyByBlanket} only by a blanket control), `
    + `${s.notRefused} not refused; ${s.other} other sentences (shown, not part of the record)`;
}
