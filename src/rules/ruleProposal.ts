/**
 * HL-03 and HL-04: one notion of "a deny pattern for a command AMC read", shared by `amc rules propose` and the log of
 * matching calls. AMC does not understand the sentences the commands were read from.
 *
 * `proposedDenyPattern` is the only way a command read from a code span becomes a pattern, and `proposableReadings`
 * the only way a sentence is chosen. `proposeRuleEntries` builds one native `bash` entry with those patterns, and gives
 * for each sentence HL-01's own words about it today. It says nothing about what the entry would refuse: `amc shield
 * scan-config` checks the signed file. Nothing here writes, signs or applies anything.
 */
import YAML from "yaml";
import { commandVerdict, findToolDefinition, hostAllowedForTool, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { nativeBash, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { HOST_TOOLS, redacted, shownSpan, storedTarget } from "./ruleControls.js";
import { buildRuleCoverage, ruleId, workspaceRuleStatements, type RuleCoverage, type RuleCoverageOptions } from "./ruleCoverage.js";
import { escapeRegex, type RuleStatement } from "./ruleSegments.js";

type CoverageRule = RuleCoverage["sentences"][number];
type Result = "proposed" | "not_proposed";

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
  /** `targets`: whole and redacted, over 4,096 characters the first 4,096 and ` ... (cut)`. `patterns`: one per target, the deny pattern added for it, or null. */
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
  /** Files the loader left out, as HL-01 lists them. */
  readonly omitted: RuleCoverage["omitted"];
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
 * A sentence HL-01 did not check has no targets, so the last test leaves it out. Statements are joined to the coverage
 * by id; a listed sentence with no statement is left out.
 */
export function proposableReadings(coverage: RuleCoverage, statements: readonly RuleStatement[]): ProposableReading[] {
  const byId = new Map(statements.map(statement => [ruleId(statement), statement] as const));
  return coverage.sentences.flatMap(rule => {
    const statement = byId.get(rule.id);
    if (rule.setAsideWord === true || statement === undefined || rule.targets.every(target => target.refused)) return [];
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
/** One line, HL-01's words for the targets not refused today; none when it has none. */
const today = (rule: CoverageRule): string[] => { const words = evaluatorWords(rule); return words.length === 0 ? [] : [`Today: ${words.join("; ")}`]; };
/** A target as the JSON holds it: redacted and whole, or its first 4,096 characters and the mark. */
const jsonTarget = (target: string): string => { const stored = storedTarget(target); return stored.cutAt === undefined ? stored.target : `${stored.target} ... (cut)`; };

/** Each fetch tool's allowlist entry that admits the host, found with the guard's own host check on that entry alone. */
function admittingEntries(config: ToolsConfig, targets: readonly string[]): string[] {
  return config.tools.allowedTools.filter(tool => HOST_TOOLS.has(tool.name) && tool.context?.kind !== "mcp").flatMap(tool =>
    (tool.allow?.hostAllowlist ?? []).filter(entry => {
      const one: ToolDefinition = { ...tool, allow: { ...tool.allow, hostAllowlist: [entry] } };
      return targets.some(host => hostAllowedForTool(one, host) || hostAllowedForTool(one, `${host}.`));
    }).map(entry => `${tool.name}: its host allowlist admits this host through the entry ${shownSpan(entry)}.`));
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

/** The first bash entry with the added patterns, and the note when the entry has none. */
function entryFor(bash: ToolDefinition, pending: readonly Pending[]): NonNullable<RulesProposal["entry"]> {
  const existing = bash.deny?.argvRegexDenylist ?? [];
  const added = [...new Set(pending.flatMap(addsOf))].filter(pattern => !existing.includes(pattern));
  const noteKept = bash.why !== undefined || bash.source !== undefined;
  const proposed = { ...bash, deny: { ...bash.deny, argvRegexDenylist: [...existing, ...added] },
    ...(noteKept ? {} : { why: noteFor(pending.map(one => one.reading.rule)), source: "amc rules propose" }) };
  return { tool: "bash", action: "replace", yaml: YAML.stringify([proposed]), addedPatterns: added, noteKept };
}

/** `amc rules propose`: read only. Throws only when the rules cannot be read at all (the caller says so). */
export function proposeRuleEntries(workspace: string, options: RuleCoverageOptions = {}): RulesProposal {
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  // The config just verified is the one HL-01 judges, so the digest printed is the digest of the file judged.
  const coverage = buildRuleCoverage(workspace, snapshot.config === null ? options : { ...options, candidateConfig: snapshot.config });
  if (coverage.status !== "assessed" || snapshot.config === null) {
    return { schemaVersion: "amc.rules-propose/v1", status: "not_assessed", reason: coverage.notAssessedReason ?? snapshot.reason ?? "the tools policy could not be verified",
      folderTrusted: coverage.folderTrusted, toolsFile: { path: ".amc/tools.yaml", digestSha256: null }, sentences: [], entry: null, omitted: coverage.omitted,
      notHandled: notHandledCounts({ ...coverage, sentences: [] }, 0), nothingWritten: true };
  }
  const config = snapshot.config, bash = findToolDefinition(config, "bash");
  const readings = proposableReadings(coverage, workspaceRuleStatements(workspace).statements);
  const sentences: ProposedSentence[] = [];
  const pending: Pending[] = [];
  let overCap = 0;
  const add = (reading: ProposableReading, result: Result, patterns: readonly (string | null)[], reasons: readonly string[]) => sentences.push({ id: reading.rule.id,
    file: reading.rule.file, line: reading.rule.line, text: reading.rule.text, kind: reading.kind, targets: reading.targets.map(jsonTarget), result, patterns, reasons });
  for (const reading of readings) {
    const words = today(reading.rule), none = reading.targets.map(() => null);
    if (reading.kind === "host") { add(reading, "not_proposed", none, [...words, ...admittingEntries(config, reading.targets), HOST_SENTENCE]); continue; }
    if (reading.patterns.some(pattern => pattern === null)) { add(reading, "not_proposed", none, [...words, NULL_PATTERN]); continue; }
    // A pattern is added only for a target that commandVerdict(bash, { command }) admits; with a binaries allowlist that check refuses every target.
    const beside = reading.targets.map((target, index) => bash !== null && nativeBash(bash) && commandVerdict(bash, { command: target }).ok ? reading.patterns[index]! : null);
    if (beside.every(pattern => pattern === null)) { add(reading, "not_proposed", none, [...words, BASH_ONLY]); continue; }
    if (pending.length >= PROPOSE_CAP) { overCap += 1; continue; }
    pending.push({ reading, beside });
    add(reading, "proposed", beside, words);
  }
  return { schemaVersion: "amc.rules-propose/v1", status: "assessed", folderTrusted: coverage.folderTrusted,
    toolsFile: { path: ".amc/tools.yaml", digestSha256: snapshot.digestSha256 }, sentences,
    entry: pending.length === 0 || bash === null ? null : entryFor(bash, pending), omitted: coverage.omitted, notHandled: notHandledCounts(coverage, overCap), nothingWritten: true };
}
