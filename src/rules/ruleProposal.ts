/**
 * HL-03 and HL-04: one notion of "the check a rule could have", shared by `amc rules propose` and the advisory-rule log.
 *
 * `proposedDenyPattern` is the only way a rule's command becomes a pattern, and `advisoryRuleReadings` the only way
 * a rule is chosen. `proposeRuleEntries` builds one native `bash` entry with those patterns and judges the printed entry,
 * parsed back, with HL-01's own evaluator. Nothing here writes, signs or applies anything.
 */
import YAML from "yaml";
import { commandVerdict, findToolDefinition, hostAllowedForTool, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { nativeBash, toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { HOST_TOOLS, redacted, shownSpan } from "./ruleControls.js";
import { buildRuleCoverage, ruleId, workspaceRuleStatements, type RuleCoverage, type RuleCoverageOptions } from "./ruleCoverage.js";
import { escapeRegex, type RuleStatement } from "./ruleSegments.js";

type CoverageRule = RuleCoverage["rules"][number];
type Result = "would_be_backed" | "still_advisory" | "not_proposed";

export interface AdvisoryRuleReading {
  readonly rule: CoverageRule;
  readonly kind: "command" | "host";
  /** As read from the code spans: a command line, or a host without scheme, path or trailing dot. */
  readonly targets: readonly string[];
  /** One per target for a command rule (null when no pattern can be made); empty for a host rule. */
  readonly patterns: readonly (string | null)[];
}

export interface ProposedRule {
  readonly id: string; readonly file: string; readonly line: number; readonly text: string; readonly kind: "command" | "host";
  readonly targets: readonly string[]; readonly result: Result; readonly patterns: readonly string[]; readonly reasons: readonly string[];
}

export interface RulesProposal {
  readonly schemaVersion: "amc.rules-propose/v1";
  readonly status: "assessed" | "not_assessed" | "error";
  readonly reason?: string;
  readonly folderTrusted: boolean;
  readonly toolsFile: { readonly path: ".amc/tools.yaml"; readonly digestSha256: string | null };
  readonly rules: readonly ProposedRule[];
  readonly entry: null | { readonly tool: "bash"; readonly action: "replace"; readonly yaml: string; readonly addedPatterns: readonly string[]; readonly noteKept: boolean };
  readonly notHandled: { readonly backed: number; readonly notCheckable: number; readonly needsJudgment: number; readonly conditional: number;
    readonly pathRules: number; readonly noReading: number; readonly overCap: number };
  readonly nothingWritten: true;
}

// ponytail: 12 rules per run keeps the deny list short and the note under its 500 characters; run again for the rest.
const PROPOSE_CAP = 12;
const NOTE_FILE = /^[A-Za-z0-9._/-]{1,120}$/;
const NULL_PATTERN = "The command in this rule looks like it holds a secret, holds characters AMC does not copy into a file, or is longer than 256 characters, so no pattern is proposed.";
const BASH_ONLY = "AMC proposes deny patterns on the native bash entry only. It never proposes removing a tool or changing denyByDefault or an allowlist.";
const HOST_SENTENCE = "A host is refused by an allowlist, and AMC does not propose changing one.";
const NOT_CONFIRMED = "AMC could not confirm on the printed entry that bash refuses every command in this rule by one of its deny patterns.";

/**
 * The only way a rule's command becomes a pattern: `^`, the span's words escaped and joined by `\s+`, then `(\s|$)`.
 * Escaped literals between fixed anchors cannot backtrack badly. Null for a span that looks like a secret, holds a
 * character outside printable ASCII, is over 256 characters, or (it cannot, but it is checked) does not compile.
 */
export function proposedDenyPattern(span: string): string | null {
  if (!/^[\x21-\x7e][\x20-\x7e]{0,255}$/.test(span) || redacted(span) !== span) return null;
  const pattern = `^${span.split(" ").map(escapeRegex).join("\\s+")}(\\s|$)`;
  try { new RegExp(pattern, "i"); } catch { return null; }
  return pattern;
}

/**
 * The one selector: advisory rules whose reason is that a check could be written, read as a command or a host, with no
 * condition word. Statements are joined to the coverage by rule id; a coverage rule with no statement is left out.
 */
export function advisoryRuleReadings(coverage: RuleCoverage, statements: readonly RuleStatement[]): AdvisoryRuleReading[] {
  const byId = new Map(statements.map(statement => [ruleId(statement), statement] as const));
  return coverage.rules.flatMap(rule => {
    const statement = byId.get(rule.id);
    if (rule.state !== "advisory" || rule.reason !== "check_could_be_written" || rule.conditional !== false || statement === undefined) return [];
    if (statement.shape !== "command" && statement.shape !== "host") return [];
    return [{ rule, kind: statement.shape, targets: statement.targets,
      patterns: statement.shape === "command" ? statement.targets.map(proposedDenyPattern) : [] }];
  });
}

/** Where every security rule the selector leaves out is counted; the order makes the counts disjoint. */
function notHandledCounts(coverage: RuleCoverage, overCap: number): RulesProposal["notHandled"] {
  const counts = { backed: 0, notCheckable: 0, needsJudgment: 0, conditional: 0, pathRules: 0, noReading: 0, overCap };
  for (const rule of coverage.rules) {
    if (rule.state === "backed") counts.backed += 1;
    else if (rule.state === "not_checkable") counts.notCheckable += 1;
    else if (rule.reason === "needs_judgment") counts.needsJudgment += 1;
    else if (rule.conditional === true) counts.conditional += 1;
    else if (rule.shape === "path_write" || rule.shape === "path_read") counts.pathRules += 1;
    else if (rule.shape !== "command" && rule.shape !== "host") counts.noReading += 1;
  }
  return counts;
}

/** The evaluator's own words for a rule: its gaps, then the detail of each tool that counts as allowing. */
const evaluatorWords = (rule: CoverageRule): string[] =>
  [...new Set([...rule.gaps, ...rule.controls.filter(control => control.verdict === "allows").map(control => control.detail)])];

/** Each fetch tool's allowlist entry that admits the host, found with the guard's own host check on that entry alone. */
function admittingEntries(config: ToolsConfig, targets: readonly string[]): string[] {
  return config.tools.allowedTools.filter(tool => HOST_TOOLS.has(tool.name) && tool.context?.kind !== "mcp").flatMap(tool =>
    (tool.allow?.hostAllowlist ?? []).filter(entry => {
      const one: ToolDefinition = { ...tool, allow: { ...tool.allow, hostAllowlist: [entry] } };
      return targets.some(host => hostAllowedForTool(one, host) || hostAllowedForTool(one, `${host}.`));
    }).map(entry => `${tool.name}: its host allowlist admits this host through the entry ${shownSpan(entry)}.`));
}

/**
 * The claim, made in this one place (the lane's cut line removes it here): the rule is backed when HL-01's evaluator
 * judges the printed entry, and the real `commandVerdict` on that entry refuses every target by one of its deny patterns,
 * so a refusal that comes only from an invalid pattern never counts.
 */
function wouldBeBacked(candidate: RuleCoverage, bash: ToolDefinition | null, id: string, targets: readonly string[]): boolean {
  if (bash === null || candidate.rules.find(rule => rule.id === id)?.state !== "backed") return false;
  const patterns = bash.deny?.argvRegexDenylist ?? [];
  return targets.every(target => {
    const verdict = commandVerdict(bash, { command: target });
    return !verdict.ok && verdict.kind === "deny" && patterns.includes(verdict.pattern ?? "");
  });
}

const claimSentence = (patterns: readonly string[]): string =>
  `With the entry below, bash refuses this command by the deny pattern ${patterns.join(", ")}, also with more arguments after it `
  + "and when it is run inside a longer command line. It does not refuse the same command with its arguments in another order.";

/** `why` names rule ids with file:line (a file name only when it is plain), or the ids alone when that would pass 500 characters. */
function noteFor(rules: readonly CoverageRule[]): string {
  const say = (items: string[]) => `Deny patterns proposed by amc rules propose for rules ${items.join(", ")}.`;
  const full = say(rules.map(rule => NOTE_FILE.test(rule.file) ? `${rule.id} (${rule.file}:${rule.line})` : rule.id));
  return full.length <= 500 ? full : say([...new Set(rules.map(rule => rule.id))]);
}

interface Pending { readonly reading: AdvisoryRuleReading; readonly adds: readonly string[] }

/** The printed entry parsed back, in place of the first bash entry, judged by HL-01; one result per pending rule. */
function judgeCandidate(workspace: string, options: RuleCoverageOptions, config: ToolsConfig, bash: ToolDefinition, pending: readonly Pending[]):
  { entry: NonNullable<RulesProposal["entry"]>; results: Map<string, Omit<ProposedRule, "id" | "file" | "line" | "text" | "kind" | "targets">> } {
  const existing = bash.deny?.argvRegexDenylist ?? [];
  const added = [...new Set(pending.flatMap(one => one.adds))].filter(pattern => !existing.includes(pattern));
  const noteKept = bash.why !== undefined || bash.source !== undefined;
  const proposed = { ...bash, deny: { ...bash.deny, argvRegexDenylist: [...existing, ...added] },
    ...(noteKept ? {} : { why: noteFor(pending.map(one => one.reading.rule)), source: "amc rules propose" }) };
  const yaml = YAML.stringify([proposed]);
  const results = new Map<string, Omit<ProposedRule, "id" | "file" | "line" | "text" | "kind" | "targets">>();
  let candidate: RuleCoverage | null = null, candidateBash: ToolDefinition | null = null;
  try {
    const [parsed] = YAML.parse(yaml) as unknown[];
    const at = config.tools.allowedTools.indexOf(bash);
    const candidateConfig = toolsConfigSchema.parse({ ...config, tools: { ...config.tools,
      allowedTools: config.tools.allowedTools.map((tool, index) => index === at ? parsed : tool) } });
    candidate = buildRuleCoverage(workspace, { ...options, candidateConfig });
    candidateBash = findToolDefinition(candidateConfig, "bash");
  } catch { candidate = null; }
  for (const { reading, adds } of pending) {
    const rule = candidate?.rules.find(one => one.id === reading.rule.id);
    const backed = candidate !== null && wouldBeBacked(candidate, candidateBash, reading.rule.id, reading.targets);
    results.set(`${reading.rule.id}\0${reading.rule.line}`, backed
      ? { result: "would_be_backed", patterns: adds, reasons: [claimSentence(adds)] }
      : { result: "still_advisory", patterns: adds, reasons: [...(rule === undefined || rule.gaps.length === 0 ? [NOT_CONFIRMED] : rule.gaps), BASH_ONLY] });
  }
  return { entry: { tool: "bash", action: "replace", yaml, addedPatterns: added, noteKept }, results };
}

/** `amc rules propose`: read only. Throws only when the rules cannot be read at all (the caller says so). */
export function proposeRuleEntries(workspace: string, options: RuleCoverageOptions = {}): RulesProposal {
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  const coverage = buildRuleCoverage(workspace, snapshot.config === null ? options : { ...options, candidateConfig: snapshot.config });
  if (coverage.status !== "assessed" || snapshot.config === null) {
    return { schemaVersion: "amc.rules-propose/v1", status: "not_assessed", reason: coverage.notAssessedReason ?? snapshot.reason ?? "the tools policy could not be verified",
      folderTrusted: coverage.folderTrusted, toolsFile: { path: ".amc/tools.yaml", digestSha256: null }, rules: [], entry: null,
      notHandled: notHandledCounts({ ...coverage, rules: [] }, 0), nothingWritten: true };
  }
  const config = snapshot.config, bash = findToolDefinition(config, "bash");
  const readings = advisoryRuleReadings(coverage, workspaceRuleStatements(workspace).statements);
  const shown = (reading: AdvisoryRuleReading) => ({ id: reading.rule.id, file: reading.rule.file, line: reading.rule.line, text: reading.rule.text,
    kind: reading.kind, targets: reading.targets.map(target => redacted(target).slice(0, 120)) });
  const rules: ({ readonly reading: AdvisoryRuleReading } & Partial<ProposedRule>)[] = [];
  const pending: Pending[] = [];
  let overCap = 0;
  for (const reading of readings) {
    const words = evaluatorWords(reading.rule);
    if (reading.kind === "host") { rules.push({ reading, result: "not_proposed", patterns: [], reasons: [...words, ...admittingEntries(config, reading.targets), HOST_SENTENCE] }); continue; }
    if (reading.patterns.some(pattern => pattern === null)) { rules.push({ reading, result: "not_proposed", patterns: [], reasons: [NULL_PATTERN, ...words] }); continue; }
    // A pattern is added only for a target bash runs today; a target bash refuses (or every call, with a binaries allowlist) gets none.
    const adds = bash === null || !nativeBash(bash) ? [] : reading.targets.flatMap((target, index) => commandVerdict(bash, { command: target }).ok ? [reading.patterns[index]!] : []);
    if (adds.length === 0) { rules.push({ reading, result: "not_proposed", patterns: [], reasons: [...words, BASH_ONLY] }); continue; }
    if (pending.length >= PROPOSE_CAP) { overCap += 1; continue; }
    pending.push({ reading, adds });
    rules.push({ reading });
  }
  const judged = pending.length === 0 || bash === null ? null : judgeCandidate(workspace, options, config, bash, pending);
  return { schemaVersion: "amc.rules-propose/v1", status: "assessed", folderTrusted: coverage.folderTrusted,
    toolsFile: { path: ".amc/tools.yaml", digestSha256: snapshot.digestSha256 },
    rules: rules.map(({ reading, ...rest }) => ({ ...shown(reading), ...(rest.result === undefined ? judged!.results.get(`${reading.rule.id}\0${reading.rule.line}`)! : rest) } as ProposedRule)),
    entry: judged?.entry ?? null, notHandled: notHandledCounts(coverage, overCap), nothingWritten: true };
}
