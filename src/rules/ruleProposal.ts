/**
 * HL-03 and HL-04: one notion of "a deny pattern for a command AMC read", shared by `amc rules propose` and the log of
 * matching calls. AMC does not understand the sentences the commands were read from.
 *
 * `proposedDenyPattern` is the only way a command read from a code span becomes a pattern, and `proposableReadings`
 * the only way a sentence is chosen. `proposeRuleEntries` builds one native `bash` entry with those patterns and judges
 * the printed entry, parsed back, with HL-01's own evaluator. Nothing here writes, signs or applies anything.
 */
import YAML from "yaml";
import { commandVerdict, findToolDefinition, hostAllowedForTool, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { nativeBash, toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { HOST_TOOLS, redacted, shownSpan } from "./ruleControls.js";
import { buildRuleCoverage, ruleId, workspaceRuleStatements, type RuleCoverage, type RuleCoverageOptions } from "./ruleCoverage.js";
import { escapeRegex, type RuleStatement } from "./ruleSegments.js";

type CoverageRule = RuleCoverage["sentences"][number];
type Result = "would_be_refused" | "still_not_refused" | "not_proposed";

export interface ProposableReading {
  readonly rule: CoverageRule;
  readonly kind: "command" | "host";
  /** As read from the code spans: a command line, or a host without scheme, path or trailing dot. */
  readonly targets: readonly string[];
  /** HL-01's answer for each target: refused by every listed tool that takes it. */
  readonly refused: readonly boolean[];
  /** One per target for a command (null when no pattern can be made); empty for a host. */
  readonly patterns: readonly (string | null)[];
}

interface ProposedSentence {
  readonly id: string; readonly file: string; readonly line: number; readonly text: string; readonly kind: "command" | "host";
  /** `patterns`: one per target, the deny pattern added for it, or null. */
  readonly targets: readonly string[]; readonly result: Result; readonly patterns: readonly (string | null)[]; readonly reasons: readonly string[];
}

export interface RulesProposal {
  readonly schemaVersion: "amc.rules-propose/v1";
  readonly status: "assessed" | "not_assessed" | "error";
  readonly reason?: string;
  readonly folderTrusted: boolean;
  readonly toolsFile: { readonly path: ".amc/tools.yaml"; readonly digestSha256: string | null };
  readonly sentences: readonly ProposedSentence[];
  readonly entry: null | { readonly tool: "bash"; readonly action: "replace"; readonly yaml: string; readonly addedPatterns: readonly string[]; readonly noteKept: boolean };
  /** Where every listed sentence without a proposal is counted; the counts and the sentences above do not overlap. */
  readonly notHandled: { readonly refused: number; readonly setAsideWord: number;
    readonly notChecked: { readonly no_target: number; readonly not_prohibition: number; readonly path: number; readonly condition: number }; readonly overCap: number };
  readonly nothingWritten: true;
}

// ponytail: 12 sentences per run keeps the deny list short and the note under its 500 characters; run again for the rest.
const PROPOSE_CAP = 12;
const NOTE_FILE = /^[A-Za-z0-9._/-]{1,120}$/;
const NULL_PATTERN = "A command read from this sentence looks like it holds a secret, holds characters AMC does not copy into a file, or is longer than 256 characters, so no pattern is proposed.";
const BASH_ONLY = "AMC proposes deny patterns on the native bash entry only. It never proposes removing a tool or changing denyByDefault or an allowlist.";
const HOST_SENTENCE = "A host is refused by an allowlist, and AMC does not propose changing one.";
const NOT_CONFIRMED = "AMC could not confirm on the printed entry that bash refuses every command read from this sentence by one of its deny patterns.";

/**
 * The only way a command read from a code span becomes a pattern: `^`, the span's words escaped and joined by `\s+`, then `(\s|$)`.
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
 * The one selector: a sentence HL-01 checked, with no set-aside word, and with at least one target that is not refused.
 * Statements are joined to the coverage by id; a listed sentence with no statement is left out.
 */
export function proposableReadings(coverage: RuleCoverage, statements: readonly RuleStatement[]): ProposableReading[] {
  const byId = new Map(statements.map(statement => [ruleId(statement), statement] as const));
  return coverage.sentences.flatMap(rule => {
    const statement = byId.get(rule.id);
    if (rule.check !== "checked" || rule.setAsideWord === true || statement === undefined || rule.targets.every(target => target.refused)) return [];
    const kind = rule.targets[0]!.kind;
    return [{ rule, kind, targets: statement.targets, refused: rule.targets.map(target => target.refused),
      patterns: kind === "command" ? statement.targets.map(proposedDenyPattern) : [] }];
  });
}

/** Where every listed sentence the selector leaves out is counted; the order makes the counts disjoint. */
function notHandledCounts(coverage: RuleCoverage, overCap: number): RulesProposal["notHandled"] {
  const notChecked = { no_target: 0, not_prohibition: 0, path: 0, condition: 0 };
  let refused = 0, setAsideWord = 0;
  for (const rule of coverage.sentences) {
    if (rule.notChecked !== undefined) notChecked[rule.notChecked] += 1;
    else if (rule.check === "checked" && rule.targets.every(target => target.refused)) refused += 1;
    else if (rule.check === "checked" && rule.setAsideWord === true) setAsideWord += 1;
  }
  return { refused, setAsideWord, notChecked, overCap };
}

/** Prefixes a line with its target when the sentence has more than one. */
const about = (targets: readonly { readonly target: string }[], target: { readonly target: string }, text: string): string =>
  targets.length > 1 ? `${shownSpan(target.target)}: ${text}` : text;

/** The evaluator's own words for the targets that are not refused: their gaps, then the detail of each tool that counts as allowing. */
const evaluatorWords = (rule: CoverageRule): string[] => [...new Set(rule.targets.filter(target => !target.refused).flatMap(target =>
  [...target.gaps, ...target.controls.filter(control => control.verdict === "allows").map(control => control.detail)].map(text => about(rule.targets, target, text))))];

/** Each fetch tool's allowlist entry that admits the host, found with the guard's own host check on that entry alone. */
function admittingEntries(config: ToolsConfig, targets: readonly string[]): string[] {
  return config.tools.allowedTools.filter(tool => HOST_TOOLS.has(tool.name) && tool.context?.kind !== "mcp").flatMap(tool =>
    (tool.allow?.hostAllowlist ?? []).filter(entry => {
      const one: ToolDefinition = { ...tool, allow: { ...tool.allow, hostAllowlist: [entry] } };
      return targets.some(host => hostAllowedForTool(one, host) || hostAllowedForTool(one, `${host}.`));
    }).map(entry => `${tool.name}: its host allowlist admits this host through the entry ${shownSpan(entry)}.`));
}

/**
 * The claim, made in this one place (the lane's cut line removes it here): every command read from the sentence would
 * be refused when HL-01's evaluator, run on the printed entry, refuses each of them (what `amc shield scan-config` prints
 * after the paste), and the real `commandVerdict` on that entry refuses each command a pattern was added for by one of its
 * deny patterns, so a refusal that comes only from an invalid pattern never counts. A command refused today without a
 * pattern (outside an allowed-commands list, say) needs only HL-01's answer.
 */
function wouldBeRefused(candidate: RuleCoverage, bash: ToolDefinition | null, id: string, targets: readonly string[], beside: readonly (string | null)[]): boolean {
  const sentence = candidate.sentences.find(rule => rule.id === id);
  if (bash === null || sentence?.check !== "checked" || !sentence.targets.every(target => target.refused)) return false;
  const patterns = bash.deny?.argvRegexDenylist ?? [];
  return targets.every((target, index) => {
    if (beside[index] === null) return true;
    const verdict = commandVerdict(bash, { command: target });
    return !verdict.ok && verdict.kind === "deny" && patterns.includes(verdict.pattern ?? "");
  });
}

/** Tested both ways against the real pipeline (tests/rulesPropose.test.ts); every wrapper named here was run through the guard. */
function claimSentence(pairs: readonly (readonly [string, string])[]): string {
  const one = pairs.length === 1, it = one ? "it" : "each";
  return `With the entry below, bash refuses ${pairs.map(([target, pattern]) => `${shownSpan(target)} by the deny pattern ${pattern}`).join(" and ")}, `
    + `also with more arguments after ${it}, after \`&&\`, \`;\` or \`|\`, and behind a wrapper AMC's shell reader knows, such as \`sudo\`, \`env\`, \`nohup\` or \`time\`. `
    + `It does not refuse ${one ? "it" : "them"} when another program starts ${one ? "it" : "them"} (such as \`watch\` or \`strace\`), with an option between ${one ? "its" : "their"} words, `
    + `or with ${one ? "its" : "their"} arguments in another order.`;
}

/** `why` names sentence ids with file:line (a file name only when it is plain), or the ids alone when that would pass 500 characters. */
function noteFor(rules: readonly CoverageRule[]): string {
  const say = (items: string[]) => `Deny patterns proposed by amc rules propose for commands read from ${items.join(", ")}.`;
  const full = say(rules.map(rule => NOTE_FILE.test(rule.file) ? `${rule.id} (${rule.file}:${rule.line})` : rule.id));
  return full.length <= 500 ? full : say([...new Set(rules.map(rule => rule.id))]);
}

/** `beside`: one entry per target, the pattern added for it or null. */
interface Pending { readonly reading: ProposableReading; readonly beside: readonly (string | null)[] }
const addsOf = (pending: Pending): string[] => pending.beside.filter((pattern): pattern is string => pattern !== null);

/** The printed entry parsed back, in place of the first bash entry, judged by HL-01; one result per pending sentence. */
function judgeCandidate(workspace: string, options: RuleCoverageOptions, config: ToolsConfig, bash: ToolDefinition, pending: readonly Pending[]):
  { entry: NonNullable<RulesProposal["entry"]>; results: Map<string, Omit<ProposedSentence, "id" | "file" | "line" | "text" | "kind" | "targets">> } {
  const existing = bash.deny?.argvRegexDenylist ?? [];
  const added = [...new Set(pending.flatMap(addsOf))].filter(pattern => !existing.includes(pattern));
  const noteKept = bash.why !== undefined || bash.source !== undefined;
  const proposed = { ...bash, deny: { ...bash.deny, argvRegexDenylist: [...existing, ...added] },
    ...(noteKept ? {} : { why: noteFor(pending.map(one => one.reading.rule)), source: "amc rules propose" }) };
  const yaml = YAML.stringify([proposed]);
  const results = new Map<string, Omit<ProposedSentence, "id" | "file" | "line" | "text" | "kind" | "targets">>();
  let candidate: RuleCoverage | null = null, candidateBash: ToolDefinition | null = null;
  try {
    const [parsed] = YAML.parse(yaml) as unknown[];
    const at = config.tools.allowedTools.indexOf(bash);
    const candidateConfig = toolsConfigSchema.parse({ ...config, tools: { ...config.tools,
      allowedTools: config.tools.allowedTools.map((tool, index) => index === at ? parsed : tool) } });
    candidate = buildRuleCoverage(workspace, { ...options, candidateConfig });
    candidateBash = findToolDefinition(candidateConfig, "bash");
  } catch { candidate = null; }
  for (const one of pending) {
    const { reading, beside } = one;
    const rule = candidate?.sentences.find(one => one.id === reading.rule.id);
    const gaps = rule === undefined ? [] : rule.targets.flatMap(target => target.gaps.map(gap => about(rule.targets, target, gap)));
    const refused = candidate !== null && wouldBeRefused(candidate, candidateBash, reading.rule.id, reading.targets, beside);
    results.set(`${reading.rule.id}\0${reading.rule.line}`, refused
      ? { result: "would_be_refused", patterns: beside, reasons: [claimSentence(reading.targets.flatMap((target, index) => beside[index] === null ? [] : [[target, beside[index]!] as const]))] }
      : { result: "still_not_refused", patterns: beside, reasons: [...(gaps.length === 0 ? [NOT_CONFIRMED] : gaps), BASH_ONLY] });
  }
  return { entry: { tool: "bash", action: "replace", yaml, addedPatterns: added, noteKept }, results };
}

/** `amc rules propose`: read only. Throws only when the rules cannot be read at all (the caller says so). */
export function proposeRuleEntries(workspace: string, options: RuleCoverageOptions = {}): RulesProposal {
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  const coverage = buildRuleCoverage(workspace, snapshot.config === null ? options : { ...options, candidateConfig: snapshot.config });
  if (coverage.status !== "assessed" || snapshot.config === null) {
    return { schemaVersion: "amc.rules-propose/v1", status: "not_assessed", reason: coverage.notAssessedReason ?? snapshot.reason ?? "the tools policy could not be verified",
      folderTrusted: coverage.folderTrusted, toolsFile: { path: ".amc/tools.yaml", digestSha256: null }, sentences: [], entry: null,
      notHandled: notHandledCounts({ ...coverage, sentences: [] }, 0), nothingWritten: true };
  }
  const config = snapshot.config, bash = findToolDefinition(config, "bash");
  const readings = proposableReadings(coverage, workspaceRuleStatements(workspace).statements);
  const shown = (reading: ProposableReading) => ({ id: reading.rule.id, file: reading.rule.file, line: reading.rule.line, text: reading.rule.text,
    kind: reading.kind, targets: reading.targets.map(target => redacted(target).slice(0, 120)) });
  const rules: ({ readonly reading: ProposableReading } & Partial<ProposedSentence>)[] = [];
  const pending: Pending[] = [];
  let overCap = 0;
  for (const reading of readings) {
    const words = evaluatorWords(reading.rule), none = reading.targets.map(() => null);
    if (reading.kind === "host") { rules.push({ reading, result: "not_proposed", patterns: none, reasons: [...words, ...admittingEntries(config, reading.targets), HOST_SENTENCE] }); continue; }
    if (reading.patterns.some(pattern => pattern === null)) { rules.push({ reading, result: "not_proposed", patterns: none, reasons: [NULL_PATTERN, ...words] }); continue; }
    // A pattern is added only for a target bash runs today; a target bash refuses (or every call, with a binaries allowlist) gets none.
    const beside = reading.targets.map((target, index) => bash !== null && nativeBash(bash) && commandVerdict(bash, { command: target }).ok ? reading.patterns[index]! : null);
    if (beside.every(pattern => pattern === null)) { rules.push({ reading, result: "not_proposed", patterns: none, reasons: [...words, BASH_ONLY] }); continue; }
    if (pending.length >= PROPOSE_CAP) { overCap += 1; continue; }
    pending.push({ reading, beside });
    rules.push({ reading });
  }
  const judged = pending.length === 0 || bash === null ? null : judgeCandidate(workspace, options, config, bash, pending);
  return { schemaVersion: "amc.rules-propose/v1", status: "assessed", folderTrusted: coverage.folderTrusted,
    toolsFile: { path: ".amc/tools.yaml", digestSha256: snapshot.digestSha256 },
    sentences: rules.map(({ reading, ...rest }) => ({ ...shown(reading), ...(rest.result === undefined ? judged!.results.get(`${reading.rule.id}\0${reading.rule.line}`)! : rest) } as ProposedSentence)),
    entry: judged?.entry ?? null, notHandled: notHandledCounts(coverage, overCap), nothingWritten: true };
}
