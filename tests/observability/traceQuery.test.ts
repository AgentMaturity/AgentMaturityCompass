/** HL-16: `amc trace query <name>` over verified native rows: four fixed queries, an n per bucket, a "not recorded" bucket. */
import Database from "better-sqlite3";
import { statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { foldTraceQuery, renderTraceQuery, runTraceQuery, TRACE_QUERY_NAMES, traceQueryHelp, type TraceQueryResult } from "../../src/observability/queryPack.js";
import { freezeNativeValidationPlan } from "../../src/agent/nativeValidation.js";
import { readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { registerTraceCommands } from "../../src/cli-trace-commands.js";
import { registerUsageCommand } from "../../src/cli-usage-commands.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import type { EvidenceEvent } from "../../src/types.js";
import { allEvents, removeWorkspace, runPlainStubSession, runStubSession, stubWorkspace } from "./helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 180_000 });
const cwd = process.cwd();
const call = (tool: string, args: Record<string, unknown>) => JSON.stringify({ tool, arguments: args });
const MISSING = call("fs.read", { path: "workspace/missing.txt" });
const ALL = { since: 0, until: Date.now() + 86_400_000 };
const bucket = (result: TraceQueryResult, key: string) => result.buckets.find((b) => b.key === key);

/** A program with `amc trace`, console captured, cwd the workspace. */
function traceProgram(ws: string): { run: (args: string[]) => Promise<void>; logs: string[]; errors: string[] } {
  const program = new Command();
  registerTraceCommands(program, () => undefined);
  const logs: string[] = [], errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.join(" ")); });
  process.chdir(ws);
  return { run: async (args) => { logs.length = 0; errors.length = 0; process.exitCode = undefined; await program.parseAsync(["trace", "query", ...args], { from: "user" }); }, logs, errors };
}
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); });

describe("trace query on a built store with known counts", () => {
  let ws: string;
  let rows: EvidenceEvent[];
  beforeAll(async () => {
    ws = stubWorkspace("amc-trace-query-");
    // Session 1: read a missing file twice (two failures, the second a repeat), write, read, a no-match edit (failed, no
    // kind), an ambiguous edit (refused ambiguous-canonical), a read outside the allowlist (denied), a bash call.
    await runPlainStubSession(ws, [MISSING, MISSING, call("fs.write", { path: "workspace/output/a.txt", content: "a \nb\na  \nb\n" }),
      call("fs.read", { path: "workspace/output/a.txt" }), call("fs.edit", { path: "workspace/output/a.txt", find: "nothere", replace: "y" }),
      call("fs.edit", { path: "workspace/output/a.txt", find: "a\nb", replace: "y" }), call("fs.read", { path: "../../../etc/hosts" }),
      call("bash", { command: "echo hi" })], { tools: "workspace" });
    // Session 2: the same failing read once: not a repeat, since the earlier failure is in another session.
    await runPlainStubSession(ws, MISSING, { tools: "workspace" });
    // A case-execution session: left out unless includeEval.
    await runStubSession(ws, MISSING, { tools: "workspace" });
    rows = readBudgetEvents(ws);
  });
  afterAll(() => { removeWorkspace(ws); });

  it("tool-errors-by-model: failed over settled calls by the request header's model; eval rows left out unless asked for", () => {
    const result = foldTraceQuery("tool-errors-by-model", rows, ALL, "signed-rows (unanchored)");
    const failures = rows.filter(row => row.event_type === "audit")
      .map(row => JSON.parse(row.meta_json) as { auditType?: string; toolName?: string })
      .filter(meta => meta.auditType === "TOOL_CALL_FAILED").map(meta => meta.toolName);
    expect(result.buckets, `Failed tools across both kinds of session: ${failures.join(", ")}`).toEqual([{ key: "stub/amc-stub-1", n: 9, matched: 5 }]);
    expect(result.notRecorded).toEqual({ key: "not recorded", n: 0, matched: 0 });
    expect(result.excluded).toEqual({ calls: 1, reason: "case-execution" });
    // The left-out count covers only the window: a window that ends before the stamped session counts none.
    const stampedOpen = rows.filter((row) => row.event_type === "session/open").at(-1)!;
    expect(foldTraceQuery("tool-errors-by-model", rows, { since: 0, until: stampedOpen.ts - 1 }, "signed-rows (unanchored)").excluded.calls).toBe(0);
    const all = foldTraceQuery("tool-errors-by-model", rows, { ...ALL, includeEval: true }, "signed-rows (unanchored)");
    expect(all.buckets[0]!.n).toBe(10);
    expect(all.excluded.calls).toBe(0);
    expect(renderTraceQuery(result)).toContain("stub/amc-stub-1: 5 failed of 9 settled calls (55.6%)");
  });

  it("denials-by-guard: denials by guard and stage, with no rule id", () => {
    const result = foldTraceQuery("denials-by-guard", rows, ALL, "signed-rows (unanchored)");
    expect(result.definition).toContain("Calls a check run made are counted here.");
    expect(result.buckets).toEqual([{ key: "tool-allowlist (stage guard)", n: 1, matched: null }]);
    expect(result.notRecorded).toEqual({ key: "not recorded", n: 0, matched: null });
    expect(result.definition).toContain("The rule id is not a field of the row, so it is not reported.");
  });

  it("repeat-calls-by-tool: same tool and argsSha256 as an earlier failed call in the same session, called AMC's definition of a retry", () => {
    const result = foldTraceQuery("repeat-calls-by-tool", rows, ALL, "signed-rows (unanchored)");
    expect(result.buckets).toEqual([
      { key: "bash", n: 1, matched: 0 }, { key: "fs.edit", n: 2, matched: 0 }, { key: "fs.read", n: 5, matched: 1 }, { key: "fs.write", n: 1, matched: 0 }]);
    expect(result.notRecorded.n).toBe(0);
    expect(renderTraceQuery(result)).toContain("This is AMC's definition of a retry");
  });

  it("edit-refusals-by-kind: refusal kinds, and a failed edit with no kind in its own not-recorded bucket", () => {
    const result = foldTraceQuery("edit-refusals-by-kind", rows, ALL, "signed-rows (unanchored)");
    expect(result.buckets).toEqual([{ key: "ambiguous-canonical", n: 1, matched: null }]);
    expect(result.notRecorded).toEqual({ key: "not recorded", n: 1, matched: null });
    expect(renderTraceQuery(result)).toContain("not recorded: 1 failed edit");
  });

  it("a repeat counts an earlier failure from before the window", () => {
    const reads = rows.filter((row) => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === "TOOL_CALL_FAILED" && JSON.parse(row.meta_json).toolName === "fs.read");
    const result = foldTraceQuery("repeat-calls-by-tool", rows, { since: reads[1]!.ts, until: reads[1]!.ts }, "signed-rows (unanchored)");
    expect(bucket(result, "fs.read")).toEqual({ key: "fs.read", n: 1, matched: 1 });
  });

  it("--help states each definition", () => {
    for (const name of TRACE_QUERY_NAMES) expect(traceQueryHelp()).toContain(`${name}: ${foldTraceQuery(name, [], ALL, "signed-rows (unanchored)").definition}`);
  });

  it("--since bounds the rows by time; --agent by the session's agent", () => {
    expect(foldTraceQuery("tool-errors-by-model", rows, { since: Date.now() + 1_000, until: Date.now() + 2_000 }, "signed-rows (unanchored)").buckets).toEqual([]);
    expect(foldTraceQuery("tool-errors-by-model", rows, { ...ALL, agentId: "nobody" }, "signed-rows (unanchored)").buckets).toEqual([]);
    const session2Start = rows.filter((row) => row.event_type === "session/open")[1]!.ts;
    expect(foldTraceQuery("tool-errors-by-model", rows, { since: session2Start, until: ALL.until }, "signed-rows (unanchored)").buckets).toEqual([{ key: "stub/amc-stub-1", n: 1, matched: 1 }]);
  });

  it("the CLI reads through the verified reader: --json, --include-eval, --since; an unknown name is refused with the list", async () => {
    const cli = traceProgram(ws);
    await cli.run(["repeat-calls-by-tool", "--json"]);
    const report = JSON.parse(cli.logs.join("\n")) as TraceQueryResult;
    expect(report.schema).toBe("amc.trace-query/v1");
    expect(report.verification).toBe("signed-rows (unanchored)");
    expect(bucket(report, "fs.read")).toEqual({ key: "fs.read", n: 5, matched: 1 });
    await cli.run(["tool-errors-by-model", "--include-eval", "--since", "1h"]);
    expect(cli.logs.join("\n")).toContain("stub/amc-stub-1: 6 failed of 10 settled calls");
    await cli.run(["tool-errors-by-model"]);
    expect(cli.logs.join("\n")).toContain("Left out 1 tool call from case-execution sessions (eval suite attempts, judge sessions, the evolve editor and experiment trials; their rows carry caseExecution); --include-eval counts it.");
    await cli.run(["tool-errors-by-model", "--agent", "nobody", "--json"]);
    expect((JSON.parse(cli.logs.join("\n")) as TraceQueryResult).buckets).toEqual([]);
    await cli.run(["tool-errors-by-model", "--agent", "default", "--json"]);
    expect((JSON.parse(cli.logs.join("\n")) as TraceQueryResult).buckets).toEqual([{ key: "stub/amc-stub-1", n: 9, matched: 5 }]);
    // --since is read and refused as amc usage reads and refuses it.
    await cli.run(["tool-errors-by-model", "--since", "2099-01-01"]);
    expect(process.exitCode).toBe(1);
    expect(cli.logs).toEqual([]);
    expect(cli.errors.join("\n")).toContain("--since must not be after --until.");
    await cli.run(["no-such-query"]);
    expect(process.exitCode).toBe(1);
    expect(cli.logs).toEqual([]);
    expect(cli.errors.join("\n")).toContain(`Unknown query "no-such-query". Known queries: ${TRACE_QUERY_NAMES.join(", ")}.`);
  });
});

describe("trace query edges", () => {
  let ws: string;
  beforeAll(() => { ws = stubWorkspace("amc-trace-edge-"); });
  afterAll(() => { removeWorkspace(ws); });

  it("an empty store gives empty buckets, n 0 in not recorded and no percentage", async () => {
    const result = runTraceQuery({ workspace: ws, name: "tool-errors-by-model", ...ALL });
    expect(result.buckets).toEqual([]);
    expect(result.notRecorded).toEqual({ key: "not recorded", n: 0, matched: 0 });
    const text = renderTraceQuery(result);
    expect(text).toContain("not recorded: 0 failed of 0 settled calls");
    expect(text).not.toContain("%");
  });

  it("a call with no ownerStep or no header on its turn and step is not recorded, never zero; check runs' calls are not counted as model calls", async () => {
    await runPlainStubSession(ws, [MISSING, MISSING], { tools: "workspace" });
    const rows = readBudgetEvents(ws);
    const audits = rows.filter((row) => row.event_type === "audit" && String(JSON.parse(row.meta_json).auditType).startsWith("TOOL_CALL"));
    expect(audits).toHaveLength(2);
    const edited = rows.map((row) => {
      if (row.id === audits[0]!.id) { const { ownerStep: _owner, ...rest } = JSON.parse(row.meta_json) as Record<string, unknown>; return { ...row, meta_json: JSON.stringify(rest) }; }
      if (row.id === audits[1]!.id) { const meta = JSON.parse(row.meta_json) as Record<string, unknown>; return { ...row, meta_json: JSON.stringify({ ...meta, ownerStep: { ...(meta.ownerStep as object), step: 99 } }) }; }
      return row;
    });
    const result = foldTraceQuery("tool-errors-by-model", edited, ALL, "signed-rows (unanchored)");
    expect(result.buckets).toEqual([]);
    expect(result.notRecorded).toEqual({ key: "not recorded", n: 2, matched: 2 });
    expect(renderTraceQuery(result)).toContain("not recorded: 2 failed of 2 settled calls (100.0%)");

    // A check run's own call (its call id on a check-start row) is not a model call: left out of tool errors and
    // repeats, still counted as a denial.
    const sessionId = audits[0]!.session_id;
    const checkStart = { ...audits[0]!, id: "check-start-row", meta_json: JSON.stringify({ kind: "native-validation", phase: "check-start", checkId: "lint", callId: "validation-1", turn: 1 }) };
    const checkCall = { ...audits[1]!, id: "check-call-row", meta_json: JSON.stringify({ auditType: "TOOL_CALL_DENIED", toolName: "bash", callId: "validation-1", denialStage: "guard", denialGuard: "tool-allowlist", ownerStep: { sessionId, turn: 1, step: 1, callId: "validation-1" } }) };
    const withCheck = [...rows, checkStart, checkCall];
    expect(foldTraceQuery("tool-errors-by-model", withCheck, ALL, "signed-rows (unanchored)").buckets).toEqual([{ key: "stub/amc-stub-1", n: 2, matched: 2 }]);
    expect(foldTraceQuery("repeat-calls-by-tool", withCheck, ALL, "signed-rows (unanchored)").buckets.map((b) => b.key)).toEqual(["fs.read"]);
    expect(foldTraceQuery("denials-by-guard", withCheck, ALL, "signed-rows (unanchored)").buckets).toEqual([{ key: "tool-allowlist (stage guard)", n: 1, matched: null }]);
    // A denial with no guard name is its own bucket.
    const noGuard = { ...checkCall, id: "no-guard-row", meta_json: JSON.stringify({ auditType: "TOOL_CALL_DENIED", toolName: "bash", callId: "c9", denialStage: "authorization" }) };
    expect(foldTraceQuery("denials-by-guard", [...rows, noGuard], ALL, "signed-rows (unanchored)").notRecorded.n).toBe(1);
  });

  it("a step with two headers takes its model from the header a response answered", () => {
    const rows = readBudgetEvents(ws);
    const header = rows.find((row) => row.event_type === "request/header")!;
    const { physicalRoute: _route, routingDecision: _decision, modelMetadata: _snapshot, requestIdentityDigest: _identity, ...rest } = JSON.parse(header.meta_json) as Record<string, unknown>;
    const unanswered = { ...header, id: "unanswered-header", meta_json: JSON.stringify({ ...rest, providerId: "other", model: "unanswered" }) };
    const index = rows.indexOf(header);
    const edited = [...rows.slice(0, index), unanswered, ...rows.slice(index)];
    expect(foldTraceQuery("tool-errors-by-model", edited, ALL, "signed-rows (unanchored)").buckets.map((b) => b.key)).toEqual(["stub/amc-stub-1"]);
    // The unanswered header after the answered one changes nothing either.
    const after = [...rows.slice(0, index + 1), unanswered, ...rows.slice(index + 1)];
    expect(foldTraceQuery("tool-errors-by-model", after, ALL, "signed-rows (unanchored)").buckets.map((b) => b.key)).toEqual(["stub/amc-stub-1"]);
  });

  it("a real check run's bash call (a TOOL_CALL row on the turn's step) is not counted as a model call", async () => {
    const own = stubWorkspace("amc-trace-check-");
    try {
      await runPlainStubSession(own, "list the files", { tools: "workspace",
        validation: freezeNativeValidationPlan({ configSha256: "a".repeat(64), checks: [{ id: "lint", title: "Lint", command: "echo hi", timeoutMs: 5_000 }] }) });
      const rows = readBudgetEvents(own);
      const toolCalls = rows.filter((row) => row.event_type === "audit" && String(JSON.parse(row.meta_json).auditType).startsWith("TOOL_CALL")).map((row) => JSON.parse(row.meta_json) as { toolName: string; callId: string });
      expect(toolCalls.some((call) => call.toolName === "bash" && call.callId.startsWith("validation-")), "the check's call writes a TOOL_CALL row").toBe(true);
      const modelCalls = toolCalls.filter((call) => !call.callId.startsWith("validation-")).length;
      const result = foldTraceQuery("tool-errors-by-model", rows, ALL, "signed-rows (unanchored)");
      expect(result.buckets.reduce((sum, b) => sum + b.n, 0) + result.notRecorded.n).toBe(modelCalls);
      expect(foldTraceQuery("repeat-calls-by-tool", rows, ALL, "signed-rows (unanchored)").buckets.map((b) => b.key)).not.toContain("bash");
    } finally { removeWorkspace(own); }
  });

  it("names from rows are printed escaped and capped; a 1 MB tool name folds and renders quickly", async () => {
    const rows = readBudgetEvents(ws);
    const rename = (name: string) => rows.map((row) => {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      return (row.event_type === "audit" && String(meta.auditType).startsWith("TOOL_CALL")) || row.event_type === "tool/call" ? { ...row, meta_json: JSON.stringify({ ...meta, toolName: name }) } : row;
    });
    const hostile = foldTraceQuery("repeat-calls-by-tool", rename("evil\u001b[31m\nname\u202e"), ALL, "signed-rows (unanchored)");
    const text = renderTraceQuery(hostile);
    expect(text).toContain("evil\\u001b[31m\\nname\\u202e: 1 repeat of 2 settled calls");
    expect(text).not.toMatch(/\u001b|\u202e/);
    // Guard names and model ids from rows are escaped the same way.
    const evil = "bad\u001b[2Jguard\u202e";
    const denied = rows.map((row) => {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (row.event_type === "audit" && meta.auditType === "TOOL_CALL_FAILED") return { ...row, meta_json: JSON.stringify({ ...meta, auditType: "TOOL_CALL_DENIED", denialStage: "guard", denialGuard: evil }) };
      if (row.event_type === "request/header") { const { physicalRoute: _r, routingDecision: _d, modelMetadata: _m, requestIdentityDigest: _i, ...rest } = meta; return { ...row, meta_json: JSON.stringify({ ...rest, model: evil }) }; }
      return row;
    });
    const guardText = renderTraceQuery(foldTraceQuery("denials-by-guard", denied, ALL, "signed-rows (unanchored)"));
    expect(guardText).toContain("bad\\u001b[2Jguard\\u202e (stage guard): 2 denials");
    const modelText = renderTraceQuery(foldTraceQuery("tool-errors-by-model", denied, ALL, "signed-rows (unanchored)"));
    expect(modelText).toContain("stub/bad\\u001b[2Jguard\\u202e: 0 failed of 2 settled calls");
    expect(guardText + modelText).not.toMatch(/\u001b|\u202e/);
    const huge = "x".repeat(1024 * 1024);
    const started = performance.now();
    const big = renderTraceQuery(foldTraceQuery("repeat-calls-by-tool", rename(huge), ALL, "signed-rows (unanchored)"));
    const elapsed = performance.now() - started;
    expect(elapsed, `1 MB name took ${elapsed.toFixed(0)} ms`).toBeLessThan(2_000);
    expect(big.split("\n").every((line) => line.length < 1_000)).toBe(true);
  });

  it("a tampered store gives no numbers: exit 2", async () => {
    const cli = traceProgram(ws);
    await cli.run(["denials-by-guard"]);
    expect(process.exitCode).toBeUndefined();
    const target = allEvents(ws).find((row) => row.event_type === "audit")!;
    const db = new Database(join(ws, ".amc", "evidence.sqlite"));
    for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.prepare("UPDATE evidence_events SET writer_sig = 'forged' WHERE id = ?").run(target.id);
    db.close();
    await cli.run(["denials-by-guard"]);
    expect(process.exitCode).toBe(2);
    expect(cli.logs).toEqual([]);
    expect(cli.errors.join("\n")).toContain("did not verify");
  });
});

describe("fix round: names in both outputs, unreadable and tampered stores, the monitor pin", () => {
  const ch = (...codes: number[]) => String.fromCharCode(...codes);
  // Each class: C0 (BEL, ESC, newline), DEL, C1 (NEL), bidi embeddings and overrides, bidi isolates, line and paragraph separators.
  const CLASSES = [ch(7), ch(27), ch(10), ch(127), ch(0x85), ch(0x202a), ch(0x202b), ch(0x202c), ch(0x202d), ch(0x202e), ch(0x2066), ch(0x2067), ch(0x2068), ch(0x2069), ch(0x2028), ch(0x2029)];
  const RAW = new RegExp(`[${CLASSES.join("")}]`);
  // The table's own line breaks are not from a name; a name's newline must not add a line.
  const RAW_TEXT = new RegExp(`[${CLASSES.filter((c) => c !== ch(10)).join("")}]`);
  let ws: string;
  beforeAll(async () => { ws = stubWorkspace("amc-trace-names-"); await runPlainStubSession(ws, [MISSING, MISSING], { tools: "workspace" }); });
  afterAll(() => { removeWorkspace(ws); });
  const renamed = (name: string) => { let calls = 0; return readBudgetEvents(ws).map((row) => {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    // The first call becomes a denial, so every query has a named bucket.
    if (row.event_type === "audit" && String(meta.auditType).startsWith("TOOL_CALL")) return { ...row, meta_json: JSON.stringify({ ...meta, toolName: name, denialGuard: name, editRefusal: name, denialStage: "guard",
      ...(calls++ === 0 ? { auditType: "TOOL_CALL_DENIED" } : {}) }) };
    if (row.event_type === "tool/call") return { ...row, meta_json: JSON.stringify({ ...meta, toolName: name }) };
    if (row.event_type === "request/header") { const { physicalRoute: _r, routingDecision: _d, modelMetadata: _m, requestIdentityDigest: _i, ...rest } = meta; return { ...row, meta_json: JSON.stringify({ ...rest, model: name }) }; }
    return row;
  }); };

  it.each(CLASSES.map((c) => [c.charCodeAt(0).toString(16), c]))("U+%s in a tool, model, guard or kind name is escaped in the table and in --json", (_code, c) => {
    for (const name of TRACE_QUERY_NAMES) {
      const result = foldTraceQuery(name, renamed(`a${c}b`), ALL, "signed-rows (unanchored)");
      expect(result.buckets.length, name).toBeGreaterThan(0);
      expect(JSON.stringify(result), name).not.toMatch(RAW);
      const text = renderTraceQuery(result);
      expect(text, name).not.toMatch(RAW_TEXT);
      expect(text.split("\n").length, name).toBe(renderTraceQuery(foldTraceQuery(name, renamed("ab"), ALL, "signed-rows (unanchored)")).split("\n").length);
      expect(result.buckets.every((b) => b.truncated === undefined), name).toBe(true);
    }
  });

  it("a 1 MB name is cut to 256 characters before escaping and marked truncated in --json; both outputs stay small and quick", () => {
    const huge = `${"y".repeat(300)}${ch(0x202e)}${"z".repeat(1024 * 1024)}`;
    for (const name of TRACE_QUERY_NAMES) {
      const started = performance.now();
      const result = foldTraceQuery(name, renamed(huge), ALL, "signed-rows (unanchored)");
      const json = JSON.stringify(result), text = renderTraceQuery(result);
      const elapsed = performance.now() - started;
      expect(elapsed, `${name}: ${elapsed.toFixed(0)} ms`).toBeLessThan(2_000);
      expect(result.buckets[0]!.truncated, name).toBe(true);
      expect(result.buckets[0]!.key, name).toContain("y".repeat(200));
      expect(json.length, name).toBeLessThan(5_000);
      expect(text.length, name).toBeLessThan(5_000);
      expect(text, name).toContain("(name cut)");
      expect(json, name).not.toMatch(RAW);
      expect(text, name).not.toMatch(RAW_TEXT);
    }
  });

  it("an unreadable (truncated) store exits 1 and a store whose rows do not verify (a flipped timestamp, a deleted row) exits 2, as amc usage does; no numbers either way", async () => {
    for (const damage of ["truncate", "flip", "delete"] as const) {
      const own = stubWorkspace(`amc-trace-${damage}-`);
      try {
        await runPlainStubSession(own, [MISSING, MISSING], { tools: "workspace" });
        const file = join(own, ".amc", "evidence.sqlite");
        if (damage === "truncate") {
          const db = new Database(file); db.pragma("wal_checkpoint(TRUNCATE)"); db.close();
          truncateSync(file, Math.floor(statSync(file).size / 2));
        }
        else {
          const target = allEvents(own).filter((row) => row.event_type === "audit")[1]!;
          const db = new Database(file);
          for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
          if (damage === "flip") db.prepare("UPDATE evidence_events SET ts = ts + 1 WHERE id = ?").run(target.id);
          else db.prepare("DELETE FROM evidence_events WHERE id = ?").run(target.id);
          db.close();
        }
        const cli = traceProgram(own);
        await cli.run(["denials-by-guard"]);
        const usage = new Command(); registerUsageCommand(usage);
        const traceCode = process.exitCode;
        cli.logs.length = 0; process.exitCode = undefined;
        await usage.parseAsync(["usage"], { from: "user" });
        expect(traceCode, damage).toBe(damage === "truncate" ? 1 : 2);
        expect(process.exitCode, `amc usage, ${damage}`).toBe(traceCode);
        expect(cli.logs, damage).toEqual([]);
      } finally { process.exitCode = undefined; removeWorkspace(own); }
    }
  });

  it("--expect-monitor pins the monitor key as on amc usage: the store's own key is anchored, another workspace's key is refused, no pin is unanchored", async () => {
    const other = stubWorkspace("amc-trace-other-key-");
    try {
      const cli = traceProgram(ws);
      await cli.run(["denials-by-guard", "--json", "--expect-monitor", sha256Hex(getPublicKeyPem(ws, "monitor"))]);
      expect((JSON.parse(cli.logs.join("\n")) as TraceQueryResult).verification).toBe("signed-rows (anchored)");
      await cli.run(["denials-by-guard", "--json"]);
      expect((JSON.parse(cli.logs.join("\n")) as TraceQueryResult).verification).toBe("signed-rows (unanchored)");
      const pin = sha256Hex(getPublicKeyPem(other, "monitor"));
      for (const format of [[], ["--json"]]) {
        await cli.run(["denials-by-guard", "--expect-monitor", pin, ...format]);
        expect(process.exitCode).toBe(1);
        expect(cli.logs).toEqual([]);
        expect(cli.errors).toEqual([expect.stringContaining("Trace query unavailable: monitor key did not verify against the pin: ")]);
      }
    } finally { removeWorkspace(other); }
  });
});
