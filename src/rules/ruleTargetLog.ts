/**
 * HL-04: one audit row when a native `bash` or `web_fetch` call matches a command or a host that AMC read from a code
 * span in an instruction file and that the tools policy does not refuse (the ones `amc rules propose` picks). The
 * notion is HL-03's: a `bash` call matches when the real `commandVerdict`, on a probe entry holding exactly the deny
 * patterns `proposedDenyPattern` makes for those commands, refuses the text of the call's command arguments by one of them; a `web_fetch`
 * call matches when the URL's host, read with HL-01's `hostOf`, equals the host read. Nothing else is compared. AMC does
 * not understand the sentences, so a row never says a rule was broken. The row names sentence ids only: never sentence
 * text, a file name, the command, the URL, the host or a reason.
 *
 * The commands and hosts are read once, when the toolset is built, so a run that edits its instruction files first is
 * still compared with what it started under. A log must not stop a run: nothing here throws into the record step, and
 * a row is written through a write that does not refuse later calls when it fails.
 */
import { commandVerdict } from "../toolhub/toolhubValidators.js";
import { argumentStrings, COMMAND_ARGUMENTS, URL_ARGUMENTS } from "../toolhub/toolArgumentRoles.js";
import type { RecordedToolCall, ToolOutcome } from "../tools/toolTypes.js";
import type { EvidenceEvent } from "../types.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { cut } from "./ruleControls.js";
import { buildRuleCoverage, workspaceRuleStatements } from "./ruleCoverage.js";
import { proposableReadings } from "./ruleProposal.js";
import { hostOf } from "./ruleSegments.js";

// ponytail: per toolset, 50 rows, 32 command and 32 host sentences, 8 ids a row; lift when a run needs more and says so.
const ROW_CAP = 50, SENTENCE_CAP = 32, ID_CAP = 8;
const ROW_TYPE = "RULE_TARGET_MATCHED";
const GUARD_LABEL = /^[a-z0-9-]{1,64}$/;
const COMPARED = "Only native bash and web_fetch calls are compared, and only with commands and hosts the tools policy does not refuse. "
  + "AMC did not understand the sentences: a row does not mean a rule was broken, and no row does not mean one was followed.";
/** The pattern is matched against the call's command arguments joined (command, argv, args, binary), so the words say "the call". */
const MATCHED: Readonly<Record<string, string>> = { command: "a deny pattern made from that command, the way amc rules propose makes one, matched the call.", host: "the call's URL has that host." };

interface TargetSet { readonly commands: ReadonlyMap<string, readonly string[]>; readonly hosts: ReadonlyMap<string, readonly string[]> }
const EMPTY: TargetSet = { commands: new Map(), hosts: new Map() };

/**
 * The commands and hosts the shared selector picks for this workspace, only those the tools policy does not refuse;
 * empty when the folder is not trusted or the tools file does not verify.
 */
function readTargetSet(workspace: string): TargetSet {
  const coverage = buildRuleCoverage(workspace);
  if (!coverage.folderTrusted || coverage.status !== "assessed") return EMPTY;
  const readings = proposableReadings(coverage, workspaceRuleStatements(workspace).statements);
  const commands = new Map<string, string[]>(), hosts = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, id: string) => map.set(key, [...new Set([...(map.get(key) ?? []), id])]);
  for (const reading of readings.filter(one => one.kind === "command" && one.patterns.every(pattern => pattern !== null)).slice(0, SENTENCE_CAP)) {
    reading.patterns.forEach((pattern, index) => { if (!reading.refused[index]) add(commands, pattern!, reading.rule.id); });
  }
  for (const reading of readings.filter(one => one.kind === "host").slice(0, SENTENCE_CAP)) {
    reading.targets.forEach((host, index) => { if (!reading.refused[index]) add(hosts, host, reading.rule.id); });
  }
  return { commands, hosts };
}

/** The sentence ids whose pattern the real command check refuses this call by, one pattern at a time. */
function commandMatch(patterns: ReadonlyMap<string, readonly string[]>, args: Readonly<Record<string, unknown>>): string[] {
  if (typeof args.command !== "string" || patterns.size === 0) return [];
  // Only the call's text is compared. The real check refuses a command argument of another shape before it reads any
  // pattern; that refusal is in the call's own rows and must not hide the command from this one.
  const text = Object.fromEntries(COMMAND_ARGUMENTS.flatMap((name): [string, unknown][] => {
    const value = args[name];
    return typeof value === "string" ? [[name, value]] : Array.isArray(value) ? [[name, value.filter(item => typeof item === "string")]] : [];
  }));
  let left = [...patterns.keys()];
  const ids = new Set<string>();
  while (left.length > 0 && ids.size < ID_CAP) {
    const verdict = commandVerdict({ name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: left } }, text);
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
 * The observer one toolset builds once. Construction reads the commands and hosts and never throws or prints; a failed read is said
 * once on stderr at the first bash or web_fetch call. `observe` never throws.
 */
export function ruleTargetLog(input: { readonly workspace: string; readonly sessionId: () => string; readonly append: (row: Record<string, unknown>) => unknown }):
  { observe(execution: RecordedToolCall, outcome: ToolOutcome): void } {
  let read = EMPTY, readError: string | null = null;
  try { read = readTargetSet(input.workspace); } catch (error) { readError = oneLine(error); }
  let written = 0, missed = 0, readSaid = false, writeSaid = false;
  return {
    observe(execution, outcome) {
      try {
        if (execution.name !== "bash" && execution.name !== "web_fetch") return;
        if (readError !== null) {
          if (!readSaid) process.stderr.write(`AMC could not read the commands and hosts in this folder's instruction files (${readError}), so this set of tools compares no call with them.\n`);
          readSaid = true;
          return;
        }
        if (written >= ROW_CAP) return;
        const bash = execution.name === "bash";
        const sentenceIds = bash ? commandMatch(read.commands, execution.arguments) : hostMatch(read.hosts, execution.arguments);
        if (sentenceIds.length === 0) return;
        const guard = outcome.denied?.guardLabel ?? null;
        const row = { schemaVersion: "2026-12-03", auditType: "RULE_TARGET_MATCHED", sentenceIds, targetKind: bash ? "command" : "host", tool: execution.name,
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
          if (!writeSaid) process.stderr.write(`AMC could not record that a ${execution.name} call matched a command or host read from the instruction files (${oneLine(error)}). The run continues; later failures are counted on the next row that is written.\n`);
          writeSaid = true;
        }
      } catch { /* a log never stops a run, and the call's own rows are already written */ }
    }
  };
}

interface Row { readonly sentenceIds: string[]; readonly targetKind: string; readonly tool: string; readonly outcome: string; readonly effectiveMode: string;
  readonly denialGuard: string | null; readonly callId: string; readonly capReached: boolean; readonly missedWrites: number }

/** The recorded rows, in order; a row whose fields do not check out is skipped. */
function rowsOf(events: readonly EvidenceEvent[], sessionId?: string): Row[] {
  const rows: Row[] = [];
  for (const event of events) {
    if (event.event_type !== "audit" || (sessionId !== undefined && event.session_id !== sessionId)) continue;
    let meta: Record<string, unknown>;
    try { meta = JSON.parse(event.meta_json) as Record<string, unknown>; } catch { continue; }
    if (meta.auditType !== ROW_TYPE || !Array.isArray(meta.sentenceIds) || !meta.sentenceIds.every(id => typeof id === "string" && /^r_[a-f0-9]{12}$/.test(id))) continue;
    if (typeof meta.tool !== "string" || typeof meta.outcome !== "string" || typeof meta.effectiveMode !== "string" || typeof meta.callId !== "string") continue;
    if (meta.targetKind !== "command" && meta.targetKind !== "host") continue;
    rows.push({ sentenceIds: meta.sentenceIds as string[], targetKind: meta.targetKind, tool: meta.tool, outcome: meta.outcome, effectiveMode: meta.effectiveMode,
      denialGuard: typeof meta.denialGuard === "string" ? meta.denialGuard : null, callId: meta.callId,
      capReached: meta.capReached === true, missedWrites: typeof meta.missedWrites === "number" && Number.isSafeInteger(meta.missedWrites) ? meta.missedWrites : 0 });
  }
  return rows;
}

const shown = (text: string, max: number): string => escapeTerminalControls(cut(text.replace(/[\r\n]+/g, " "), max));

type Call = { callId: string; tool: string; targetKind: string; outcome: string; effectiveMode: string; denialGuard: string | null };

/**
 * `amc session show`: one line per sentence and matching call, in words fixed by a test, and the JSON key
 * `ruleTargetMatches`. A sentence's file, line and text come from a live read of the workspace, only when rows exist.
 */
export function describeRuleTargetRows(workspace: string, events: readonly EvidenceEvent[], sessionId?: string):
  { readonly lines: string[]; readonly json: { sentences: { id: string; found: boolean; file?: string; line?: number; text?: string; calls: Call[] }[];
    capReached: boolean; missedWrites: number } } {
  const rows = rowsOf(events, sessionId);
  if (rows.length === 0) return { lines: [], json: { sentences: [], capReached: false, missedWrites: 0 } };
  let known = new Map<string, { file: string; line: number; text: string }>();
  try { known = new Map(buildRuleCoverage(workspace).sentences.map(rule => [rule.id, { file: rule.file, line: rule.line, text: rule.text }])); } catch { /* every id reads as not found */ }
  const byId = new Map<string, Row[]>();
  for (const row of rows) for (const id of row.sentenceIds) byId.set(id, [...(byId.get(id) ?? []), row]);
  const lines: string[] = [];
  const json = [...byId].map(([id, calls]) => {
    const sentence = known.get(id);
    const from = sentence === undefined ? id : `${shown(`${sentence.file}:${sentence.line}`, 200)} ("${shown(sentence.text, 160)}")`;
    for (const call of calls) {
      lines.push(`A ${shown(call.targetKind, 10)} AMC read from ${from} matched the call ${shown(call.tool, 20)} ${shown(call.callId, 80)} `
        + `(${shown(call.outcome, 20)}${call.denialGuard === null ? "" : ` by ${shown(call.denialGuard, 64)}`}, ${shown(call.effectiveMode, 20)}): ${MATCHED[call.targetKind]}`);
    }
    return { id, found: sentence !== undefined, ...(sentence ?? {}),
      calls: calls.map(({ callId, tool, targetKind, outcome, effectiveMode, denialGuard }) => ({ callId, tool, targetKind, outcome, effectiveMode, denialGuard })) };
  });
  const capReached = rows.some(row => row.capReached), missedWrites = rows.reduce((sum, row) => sum + row.missedWrites, 0);
  if (capReached) lines.push(`Matching calls were recorded up to ${ROW_CAP} rows for one set of tools; later calls of that set of tools were not compared.`);
  if (missedWrites > 0) lines.push(`${missedWrites} row(s) of matching calls could not be written.`);
  lines.push(COMPARED);
  return { lines, json: { sentences: json, capReached, missedWrites } };
}

/** The run summary's lines, next to HP-20's; none when no row was written. */
export function ruleTargetSummaryLines(events: readonly EvidenceEvent[], sessionId: string): string[] {
  const rows = rowsOf(events, sessionId);
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.flatMap(row => row.sentenceIds))];
  return [`Commands and hosts AMC read from instruction files matched call(s) in this session (${ids.slice(0, 8).join(", ")}${ids.length > 8 ? ", ..." : ""}). `
    + `Details: amc session show ${shown(sessionId, 80)}`, COMPARED];
}
