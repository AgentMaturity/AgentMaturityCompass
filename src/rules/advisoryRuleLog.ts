/**
 * HL-04: one audit row when a native `bash` or `web_fetch` call matches what `amc rules propose` would check for a rule
 * no control backs. The notion is HL-03's: a `bash` call matches a command rule when the real `commandVerdict`, on a
 * probe entry holding exactly the proposed deny patterns, refuses the call's arguments by one of them; a `web_fetch`
 * call matches a host rule when the URL's host, read with HL-01's `hostOf`, equals the rule's target. Nothing else is
 * compared. The row names rule ids only: never rule text, a file name, the command, the URL, the host or a reason.
 *
 * The rules are read once, when the toolset is built, so a run that edits its instruction files first is still
 * compared with what it started under. A log must not stop a run: nothing here throws into the record step, and a row
 * is written through a write that does not refuse later calls when it fails.
 */
import { commandVerdict } from "../toolhub/toolhubValidators.js";
import { argumentStrings, URL_ARGUMENTS } from "../toolhub/toolArgumentRoles.js";
import type { RecordedToolCall, ToolOutcome } from "../tools/toolTypes.js";
import type { EvidenceEvent } from "../types.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { buildRuleCoverage, workspaceRuleStatements } from "./ruleCoverage.js";
import { advisoryRuleReadings } from "./ruleProposal.js";
import { hostOf } from "./ruleSegments.js";

// ponytail: per toolset, 50 rows, 32 command and 32 host rules, 8 ids a row; lift when a run needs more and says so.
const ROW_CAP = 50, RULE_CAP = 32, ID_CAP = 8;
const ROW_TYPE = "ADVISORY_RULE_WOULD_APPLY";
const GUARD_LABEL = /^[a-z0-9-]{1,64}$/;
const COMPARED = "Only native bash and web_fetch calls are compared with advisory rules, so no row does not mean a rule was followed.";

interface RuleSet { readonly commands: ReadonlyMap<string, readonly string[]>; readonly hosts: ReadonlyMap<string, readonly string[]> }
const EMPTY: RuleSet = { commands: new Map(), hosts: new Map() };

/** The shared selector's rules for this workspace; empty when the folder is not trusted or the tools file does not verify. */
function readRuleSet(workspace: string): RuleSet {
  const coverage = buildRuleCoverage(workspace);
  if (!coverage.folderTrusted || coverage.status !== "assessed") return EMPTY;
  const readings = advisoryRuleReadings(coverage, workspaceRuleStatements(workspace).statements);
  const commands = new Map<string, string[]>(), hosts = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, id: string) => map.set(key, [...new Set([...(map.get(key) ?? []), id])]);
  for (const reading of readings.filter(one => one.kind === "command" && one.patterns.every(pattern => pattern !== null)).slice(0, RULE_CAP)) {
    for (const pattern of reading.patterns) add(commands, pattern!, reading.rule.id);
  }
  for (const reading of readings.filter(one => one.kind === "host").slice(0, RULE_CAP)) for (const host of reading.targets) add(hosts, host, reading.rule.id);
  return { commands, hosts };
}

/** The rule ids whose proposed pattern the real command check refuses this call by, one pattern at a time. */
function commandMatch(patterns: ReadonlyMap<string, readonly string[]>, args: Readonly<Record<string, unknown>>): string[] {
  if (typeof args.command !== "string" || patterns.size === 0) return [];
  let left = [...patterns.keys()];
  const ids = new Set<string>();
  while (left.length > 0 && ids.size < ID_CAP) {
    const verdict = commandVerdict({ name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: left } }, args);
    if (verdict.ok || verdict.kind !== "deny" || verdict.pattern === undefined || !left.includes(verdict.pattern)) break;
    for (const id of patterns.get(verdict.pattern) ?? []) ids.add(id);
    left = left.filter(pattern => pattern !== verdict.pattern);
  }
  return [...ids].slice(0, ID_CAP);
}

const hostMatch = (hosts: ReadonlyMap<string, readonly string[]>, args: Readonly<Record<string, unknown>>): string[] =>
  [...new Set(argumentStrings(args as Record<string, unknown>, URL_ARGUMENTS).flatMap(url => hosts.get(hostOf(url) ?? "") ?? []))].slice(0, ID_CAP);

const oneLine = (error: unknown): string => escapeTerminalControls((error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, " ").slice(0, 160));

/**
 * The observer one toolset builds once. Construction reads the rules and never throws or prints; a failed read is said
 * once on stderr at the first bash or web_fetch call. `observe` never throws.
 */
export function advisoryRuleLog(input: { readonly workspace: string; readonly sessionId: () => string; readonly append: (row: Record<string, unknown>) => unknown }):
  { observe(execution: RecordedToolCall, outcome: ToolOutcome): void } {
  let rules = EMPTY, readError: string | null = null;
  try { rules = readRuleSet(input.workspace); } catch (error) { readError = oneLine(error); }
  let written = 0, missed = 0, readSaid = false, writeSaid = false;
  return {
    observe(execution, outcome) {
      try {
        if (execution.name !== "bash" && execution.name !== "web_fetch") return;
        if (readError !== null) {
          if (!readSaid) process.stderr.write(`AMC could not read the rules in this folder's instruction files (${readError}); no call in this run is compared with them.\n`);
          readSaid = true;
          return;
        }
        if (written >= ROW_CAP) return;
        const bash = execution.name === "bash";
        const ruleIds = bash ? commandMatch(rules.commands, execution.arguments) : hostMatch(rules.hosts, execution.arguments);
        if (ruleIds.length === 0) return;
        const guard = outcome.denied?.guardLabel ?? null;
        const row = { schemaVersion: "2026-12-03", auditType: "ADVISORY_RULE_WOULD_APPLY", ruleIds, ruleKind: bash ? "command" : "host", tool: execution.name,
          outcome: outcome.denied !== null ? "refused" : outcome.ok ? "completed" : "failed", effectiveMode: execution.effectiveMode,
          denialStage: outcome.denied?.stage ?? null, denialGuard: guard === null ? null : GUARD_LABEL.test(guard) ? guard : "other",
          sessionId: input.sessionId(), agentId: execution.agentId, callId: execution.callId, rootCallId: execution.rootCallId, token: execution.token,
          capReached: written + 1 >= ROW_CAP, missedWrites: missed };
        try {
          input.append(row);
          written += 1;
          missed = 0;
        } catch (error) {
          missed += 1;
          if (!writeSaid) process.stderr.write(`AMC could not record that an advisory rule's pattern matched a ${execution.name} call (${oneLine(error)}). The run continues; later failures are counted on the next row that is written.\n`);
          writeSaid = true;
        }
      } catch { /* a log never stops a run, and the call's own rows are already written */ }
    }
  };
}

interface Row { readonly ruleIds: string[]; readonly tool: string; readonly outcome: string; readonly effectiveMode: string; readonly denialGuard: string | null;
  readonly callId: string; readonly capReached: boolean; readonly missedWrites: number }

/** The recorded rows, in order; a row whose fields do not check out is skipped. */
function rowsOf(events: readonly EvidenceEvent[], sessionId?: string): Row[] {
  const rows: Row[] = [];
  for (const event of events) {
    if (event.event_type !== "audit" || (sessionId !== undefined && event.session_id !== sessionId)) continue;
    let meta: Record<string, unknown>;
    try { meta = JSON.parse(event.meta_json) as Record<string, unknown>; } catch { continue; }
    if (meta.auditType !== ROW_TYPE || !Array.isArray(meta.ruleIds) || !meta.ruleIds.every(id => typeof id === "string" && /^r_[a-f0-9]{12}$/.test(id))) continue;
    if (typeof meta.tool !== "string" || typeof meta.outcome !== "string" || typeof meta.effectiveMode !== "string" || typeof meta.callId !== "string") continue;
    rows.push({ ruleIds: meta.ruleIds as string[], tool: meta.tool, outcome: meta.outcome, effectiveMode: meta.effectiveMode,
      denialGuard: typeof meta.denialGuard === "string" ? meta.denialGuard : null, callId: meta.callId,
      capReached: meta.capReached === true, missedWrites: typeof meta.missedWrites === "number" && Number.isSafeInteger(meta.missedWrites) ? meta.missedWrites : 0 });
  }
  return rows;
}

const shown = (text: string, max: number): string => escapeTerminalControls(text.replace(/[\r\n]+/g, " ").slice(0, max));

/**
 * `amc session show`: one line per rule and matching call, in words fixed by a test, and the JSON key `advisoryRules`.
 * A rule's file, line and text come from a live rule coverage of the workspace, read only when rows exist.
 */
export function describeAdvisoryRuleRows(workspace: string, events: readonly EvidenceEvent[], sessionId?: string):
  { readonly lines: string[]; readonly json: { rules: { ruleId: string; found: boolean; file?: string; line?: number; text?: string;
    calls: { callId: string; tool: string; outcome: string; effectiveMode: string; denialGuard: string | null }[] }[]; capReached: boolean; missedWrites: number } } {
  const rows = rowsOf(events, sessionId);
  if (rows.length === 0) return { lines: [], json: { rules: [], capReached: false, missedWrites: 0 } };
  let known = new Map<string, { file: string; line: number; text: string }>();
  try { known = new Map(buildRuleCoverage(workspace).rules.map(rule => [rule.id, { file: rule.file, line: rule.line, text: rule.text }])); } catch { /* every id reads as not found */ }
  const byRule = new Map<string, Row[]>();
  for (const row of rows) for (const id of row.ruleIds) byRule.set(id, [...(byRule.get(id) ?? []), row]);
  const lines: string[] = [];
  const json = [...byRule].map(([ruleId, calls]) => {
    const rule = known.get(ruleId);
    const name = rule === undefined ? `${ruleId} (no longer found in the instruction files)` : `${ruleId} (${shown(`${rule.file}:${rule.line}`, 200)}, "${shown(rule.text, 160)}")`;
    for (const call of calls) {
      lines.push(`Advisory rule ${name}: the pattern amc rules propose suggests for the rule matched the call ${shown(call.tool, 20)} ${shown(call.callId, 80)} `
        + `(${shown(call.outcome, 20)}${call.denialGuard === null ? "" : ` by ${shown(call.denialGuard, 64)}`}, ${shown(call.effectiveMode, 20)}).`);
    }
    return { ruleId, found: rule !== undefined, ...(rule ?? {}),
      calls: calls.map(({ callId, tool, outcome, effectiveMode, denialGuard }) => ({ callId, tool, outcome, effectiveMode, denialGuard })) };
  });
  const capReached = rows.some(row => row.capReached), missedWrites = rows.reduce((sum, row) => sum + row.missedWrites, 0);
  if (capReached) lines.push(`Advisory-rule logging stopped at ${ROW_CAP} rows in one run; later calls in that run were not compared.`);
  if (missedWrites > 0) lines.push(`${missedWrites} advisory-rule row(s) could not be written.`);
  lines.push(COMPARED);
  return { lines, json: { rules: json, capReached, missedWrites } };
}

/** The run summary's lines, next to HP-20's; none when no row was written. */
export function advisoryRuleSummaryLines(events: readonly EvidenceEvent[], sessionId: string): string[] {
  const rows = rowsOf(events, sessionId);
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.flatMap(row => row.ruleIds))];
  return [`Advisory rules: the pattern amc rules propose suggests for a rule matched ${rows.length} call(s) in this run (${ids.slice(0, 8).join(", ")}${ids.length > 8 ? ", ..." : ""}). `
    + `Details: amc session show ${shown(sessionId, 80)}`, COMPARED];
}
