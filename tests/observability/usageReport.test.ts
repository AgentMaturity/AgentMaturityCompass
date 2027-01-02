/** SH-OBS-02: `amc usage` over verified rows, per-request bucketing, unknowns kept unknown, tamper -> exit 2. */
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import Database from "better-sqlite3";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildUsageReport, carriesCaseExecution, foldUsageReport, knownCost, renderUsageReport } from "../../src/observability/usageReport.js";
import { readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { parseSince, registerUsageCommand } from "../../src/cli-usage-commands.js";
import type { EvidenceEvent } from "../../src/types.js";
import { allEvents, removeWorkspace, runPlainStubSession, runStubSession, stubWorkspace } from "./helpers/stubSessionWorkspace.js";
import { budgetUsageSnapshot } from "../../src/budgets/budgets.js";
import { buildFleetInventory } from "../../src/fleet/inventory.js";
import { renderFleetInventoryText } from "../../src/fleet/inventoryRender.js";
import { runEditor } from "../../src/evolve/evolveEditor.js";

vi.setConfig({ testTimeout: 120_000 });
let ws: string;
const cwd = process.cwd();
beforeEach(() => { ws = stubWorkspace("amc-usage-"); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); removeWorkspace(ws); });

/** Rewrite one stub request pair as a provider request with reported usage, for the pure fold (signatures are not re-checked there). */
function withReportedUsage(rows: readonly EvidenceEvent[], headerId: string, ts: number, model: string, providerId = "anthropic"): EvidenceEvent[] {
  return rows.map((row) => {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (row.id === headerId) {
      // The route identity fields (physical route, model metadata snapshot, identity digest) are signed over their own
      // provider and model; a fixture cannot recompute them, and the header parser accepts their absence.
      const { physicalRoute: _route, routingDecision: _decision, modelMetadata: _snapshot, requestIdentityDigest: _identity, ...rest } = meta;
      return { ...row, ts, meta_json: JSON.stringify({ ...rest, providerId, model }) };
    }
    if ((row.event_type === "request/response") && meta.headerEventId === headerId) {
      return { ...row, meta_json: JSON.stringify({ ...meta, providerId, dispatchAttempted: true, durationMs: 120,
        usage: { reported: true, complete: true, inputTokens: 10, outputTokens: 5, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null } }) };
    }
    return row;
  });
}

describe("usage report", () => {
  it("reports stub sessions as synthetic with unreported tokens and unavailable cost; buckets per request by day and model", async () => {
    await runPlainStubSession(ws, "one");
    await runPlainStubSession(ws, "two");
    const rows = readBudgetEvents(ws);
    const now = Date.now();
    const byModel = foldUsageReport(rows, { since: now - 3_600_000, until: now + 1_000, by: "model" }, "signed-rows (unanchored)");
    expect(byModel.buckets.map((bucket) => bucket.key)).toEqual(["stub/amc-stub-1"]);
    expect(renderUsageReport(byModel)).toContain("Web searches and pictures that a company charges for are not in these numbers.");
    const stub = byModel.buckets[0]!;
    expect(stub.requests).toBe(2);
    expect(stub.syntheticRequests).toBe(2);
    expect(stub.reportedRequests).toBe(0);
    expect(stub.tokens.inputTokens.observedTokens, "stub zeros are not observations").toBeNull();
    expect(stub.cost.status).toBe("unavailable");
    expect(stub.cost.unknownRequests).toBe(2);
    expect(stub.latency.measuredRequests).toBe(2);

    // A request rewritten to a reporting provider on another local day lands in its own day and model buckets.
    const headers = rows.filter((row) => row.event_type === "request/header");
    const yesterday = now - 86_400_000;
    const edited = withReportedUsage(rows, headers[0]!.id, yesterday, "claude-x");
    const byDay = foldUsageReport(edited, { since: now - 2 * 86_400_000, until: now + 1_000, by: "day" }, "signed-rows (unanchored)");
    expect(byDay.buckets).toHaveLength(2);
    const [earlier, today] = byDay.buckets;
    expect(earlier!.tokens.inputTokens.observedTokens).toBe(10);
    expect(earlier!.tokens.outputTokens.observedTokens).toBe(5);
    expect(earlier!.tokens.cacheReadTokens.observedTokens, "an unreported component stays unreported").toBeNull();
    expect(earlier!.reportedRequests).toBe(1);
    expect(earlier!.latency.p50Ms).toBe(120);
    expect(today!.syntheticRequests).toBe(1);
    expect(byDay.totals.tokens.inputTokens.observedTokens).toBe(10);
    const models = foldUsageReport(edited, { since: 0, until: now + 1_000, by: "model" }, "signed-rows (unanchored)").buckets.map((bucket) => bucket.key);
    expect(models).toEqual(["anthropic/claude-x", "stub/amc-stub-1"]);
    // Window filter is by header timestamp: the rewritten request falls out of a window starting today.
    expect(foldUsageReport(edited, { since: now - 3_600_000, until: now + 1_000, by: "model" }, "signed-rows (unanchored)").buckets.map((b) => b.key)).toEqual(["stub/amc-stub-1"]);
  });

  it("withholds totals of a bucket holding an invalid request", async () => {
    await runPlainStubSession(ws, "one");
    const rows = readBudgetEvents(ws);
    const header = rows.find((row) => row.event_type === "request/header")!;
    const edited = withReportedUsage(rows, header.id, header.ts, "claude-x").map((row) => {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      return row.event_type === "request/response" && meta.headerEventId === header.id ? { ...row, meta_json: JSON.stringify({ ...meta, dispatchAttempted: "yes" }) } : row;
    });
    const report = foldUsageReport(edited, { since: 0, until: Date.now() + 1_000, by: "model" }, "signed-rows (unanchored)");
    expect(report.buckets[0]!.invalidRequests).toBe(1);
    expect(report.buckets[0]!.tokens.inputTokens.observedTokens).toBeNull();
    expect(report.buckets[0]!.cost.status).toBe("invalid");
    expect(renderUsageReport(report)).toContain("Tokens and cost: not shown, because the record of 1 request is damaged.");
    expect(renderUsageReport(report)).not.toMatch(/Tokens in:|Cost:|\$/);
  });

  it("`amc usage` exits 2 and prints no table when a signed row was tampered with; --json otherwise round-trips", async () => {
    await runPlainStubSession(ws, "one");
    const program = new Command();
    registerUsageCommand(program);
    const logs: string[] = [], errors: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.join(" ")); });
    process.chdir(ws);
    await program.parseAsync(["usage", "--by", "provider", "--json"], { from: "user" });
    const report = JSON.parse(logs.join("\n")) as { schema: string; verification: string; excluded: unknown; buckets: Array<{ key: string; syntheticRequests: number }> };
    expect(report.schema).toBe("amc.usage-report/v2");
    expect(report.excluded).toEqual({ requests: 0, reason: "case-execution" });
    expect(report.verification).toBe("signed-rows (unanchored)");
    // One tool-less stub session is one request: the stub answers the prompt and the turn ends.
    expect(report.buckets).toEqual([expect.objectContaining({ key: "stub", requests: 1, syntheticRequests: 1 })]);
    expect(process.exitCode).toBeUndefined();

    const target = allEvents(ws).find((row) => row.event_type === "request/header")!;
    const db = new Database(join(ws, ".amc", "evidence.sqlite"));
    // The schema's own triggers refuse the edit; an attacker with the file drops them first, so the test does too.
    for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.prepare("UPDATE evidence_events SET writer_sig = 'forged' WHERE id = ?").run(target.id);
    db.close();
    logs.length = 0;
    await program.parseAsync(["usage"], { from: "user" });
    expect(process.exitCode).toBe(2);
    expect(logs).toHaveLength(0);
    expect(errors.join("\n")).toContain("did not verify");
  });

  it("parses relative and absolute windows", () => {
    const now = 1_700_000_000_000;
    expect(parseSince("7d", now)).toBe(now - 7 * 86_400_000);
    expect(parseSince("30m", now)).toBe(now - 30 * 60_000);
    expect(parseSince("2024-01-01T00:00:00Z", now)).toBe(Date.parse("2024-01-01T00:00:00Z"));
    expect(() => parseSince("soon", now)).toThrow(/Cannot parse/);
  });

  it("buildUsageReport refuses a wrong monitor pin", async () => {
    await runStubSession(ws, "one");
    expect(() => buildUsageReport({ workspace: ws, since: 0, until: Date.now() + 1_000, by: "day", expectedMonitorFingerprint: "0".repeat(64) })).toThrow(/pin/);
  });
});

/** A program with `amc usage` whose console output is captured; the cwd is the workspace. */
function usageProgram(): { run: (args: string[]) => Promise<void>; logs: string[]; errors: string[] } {
  const program = new Command();
  registerUsageCommand(program);
  const logs: string[] = [], errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.join(" ")); });
  process.chdir(ws);
  return { run: async (args) => { logs.length = 0; errors.length = 0; await program.parseAsync(args, { from: "user" }); }, logs, errors };
}

describe("HL-17: case-execution sessions out of usage", () => {
  it("leaves out stamped requests unless includeEval, and counts only those inside the window and agent filter", async () => {
    await runPlainStubSession(ws, "ordinary");
    await runStubSession(ws, "stamped");
    await runStubSession(ws, "stamped for another agent", { agentId: "other-agent" });
    const rows = readBudgetEvents(ws);
    const window = { since: 0, until: Date.now() + 1_000, by: "model" as const };
    const plain = foldUsageReport(rows, window, "signed-rows (unanchored)");
    expect(plain.totals.requests).toBe(1);
    expect(plain.excluded).toEqual({ requests: 2, reason: "case-execution" });
    const all = foldUsageReport(rows, { ...window, includeEval: true }, "signed-rows (unanchored)");
    expect(all.totals.requests).toBe(3);
    expect(all.excluded).toEqual({ requests: 0, reason: "case-execution" });
    // The agent filter and the window apply before the count: a stamped request they drop is not "left out".
    expect(foldUsageReport(rows, { ...window, agentId: "default" }, "signed-rows (unanchored)").excluded.requests).toBe(1);
    expect(foldUsageReport(rows, { ...window, until: 1 }, "signed-rows (unanchored)").excluded.requests).toBe(0);
    expect(renderUsageReport(plain)).toContain("Left out 2 requests of test runs (eval suites, the AI that judges answers, the editor of amc evolve and trials of experiments). --include-eval counts them.");
    expect(renderUsageReport(all)).not.toContain("Left out");
  });

  it("a store with only stamped sessions reports zero totals, the excluded count and no error; --include-eval and --json", async () => {
    await runStubSession(ws, "one");
    await runStubSession(ws, "two");
    const cli = usageProgram();
    await cli.run(["usage", "--json"]);
    const report = JSON.parse(cli.logs.join("\n")) as { schema: string; excluded: unknown; buckets: unknown[]; totals: { requests: number } };
    expect(report.schema).toBe("amc.usage-report/v2");
    expect(report.excluded).toEqual({ requests: 2, reason: "case-execution" });
    expect(report.buckets).toEqual([]);
    expect(report.totals.requests).toBe(0);
    expect(process.exitCode).toBeUndefined();
    await cli.run(["usage"]);
    expect(cli.logs.join("\n")).toContain("Left out 2 requests");
    await cli.run(["usage", "--include-eval", "--json"]);
    const included = JSON.parse(cli.logs.join("\n")) as { excluded: unknown; totals: { requests: number } };
    expect(included.totals.requests).toBe(2);
    expect(included.excluded).toEqual({ requests: 0, reason: "case-execution" });
    expect(cli.errors).toEqual([]);
  });

  it("the kinds the left-out line names are stamped: the evolve editor here (eval suite attempts: evalSuite.test.ts; judge sessions: evaluatorReview3Ledger.test.ts; experiment trials: experimentExecutedTrials.test.ts and runStubSession)", async () => {
    const edit = await runEditor({ workspace: ws, provider: { providerId: "stub" }, view: { persona: "P.", tasks: [{ prompt: "t", criteria: ["pass"] }] }, loopId: "loop-1" });
    expect(edit.sessionId).not.toBeNull();
    const open = readBudgetEvents(ws).find((row) => row.session_id === edit.sessionId && row.event_type === "session/open")!;
    expect(String((JSON.parse(open.meta_json) as { caseExecution?: { casebookId?: string } }).caseExecution?.casebookId)).toBe("evolve-editor:loop-1");
    expect(buildUsageReport({ workspace: ws, since: 0, until: Date.now() + 1_000, by: "day" }).totals.requests).toBe(0);
  });

  it("budgets keep counting stamped requests: the filter lives in the usage fold, not in readBudgetEvents", async () => {
    await runStubSession(ws, "stamped");
    const rows = readBudgetEvents(ws);
    const stamped = rows.filter((row) => row.event_type === "request/header" && carriesCaseExecution(row));
    expect(stamped).toHaveLength(1);
    expect(budgetUsageSnapshot(ws, "default").daily.llmPreparedRequests).toBe(1);
    expect(buildUsageReport({ workspace: ws, since: 0, until: Date.now() + 1_000, by: "day" }).excluded.requests).toBe(1);
    // The fleet page's per-agent spend reads the same fold with case executions counted, as budgets do, and says so.
    // A test attempt alone is no work of the agent, so a chat puts it on the page first.
    await runPlainStubSession(ws, "a chat");
    const fleet = await buildFleetInventory(ws);
    expect(fleet.agents.find((agent) => agent.agentId === "default")?.cost).toMatchObject({ calls: 2, estimatedUsd: 0, unknownCalls: 0 });
    expect(renderFleetInventoryText(fleet)).toContain("no cost");
    const { fleetInventoryHtml } = await import("../../src/console/assets/fleetInventory.js");
    expect(fleetInventoryHtml(fleet, { card: (_title: string, body: string) => body, metric: () => "" })).toContain("<td>no cost</td>");
    expect(renderFleetInventoryText(fleet)).toContain("Calls from case-execution sessions (eval suite attempts, judge sessions, the evolve editor and experiment trials) are included.");
  });
});

it("each grouping counts local and plan requests as costing nothing", async () => {
  await runPlainStubSession(ws, "one");
  const rows = readBudgetEvents(ws), header = rows.find(row => row.event_type === "request/header")!;
  for (const provider of ["ollama", "lmstudio", "vllm", "llamacpp", "ondevice", "codex", "chatgpt"]) {
    const changed = withReportedUsage(rows, header.id, header.ts, "fixture", provider);
    for (const by of ["day", "session", "model", "provider", "agent", "project"] as const) {
      const projects = { bySession: new Map([[header.session_id, "Notes"]]), notes: [] };
      const report = foldUsageReport(changed, { since: 0, until: Date.now() + 1000, by, projects }, "signed-rows (unanchored)");
      if (by === "project") expect(report.buckets.map(bucket => bucket.key)).toEqual(["Notes"]);
      expect(report.buckets).toHaveLength(1);
      for (const bucket of [report.totals, report.buckets[0]!]) {
        expect(bucket.unpaidRequests, provider + " " + by).toBe(1);
        expect(knownCost(bucket)).toEqual({ usd: 0, unknownRequests: 0 });
      }
      expect(renderUsageReport(report)).toContain("Cost: none. The AI runs on this computer, or a plan covers it.");
    }
  }
});

it("cloud and unpriced calls keep their unknown cost beside local calls", async () => {
  await runPlainStubSession(ws, "one");
  await runPlainStubSession(ws, "two");
  const rows = readBudgetEvents(ws), [one, two] = rows.filter(row => row.event_type === "request/header");
  const local = withReportedUsage(rows, one!.id, one!.ts, "fixture", "ollama");
  for (const [provider, model] of [["ollama", "big:cloud"], ["ollama", "big-cloud"], ["anthropic", "unpriced"], ["unknown", "fixture"]] as const) {
    const report = foldUsageReport(withReportedUsage(local, two!.id, two!.ts, model, provider),
      { since: 0, until: Date.now() + 1000, by: "model" }, "signed-rows (unanchored)");
    const other = report.buckets.find(row => row.key === provider + "/" + model)!;
    expect(other.unpaidRequests).toBe(0);
    expect(knownCost(other)).toEqual({ usd: null, unknownRequests: 1 });
    expect(report.totals.unpaidRequests).toBe(1);
    expect(knownCost(report.totals)).toEqual({ usd: null, unknownRequests: 1 });
    expect(renderUsageReport(report)).toContain("Cost: not known. 1 request cost nothing.");
  }
});

it("an empty time window names the absence of requests and the key used to check records", async () => {
  process.chdir(ws);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const command = new Command();
  registerUsageCommand(command);
  await command.parseAsync(["usage"], { from: "user" });
  const text = log.mock.calls.flat().join("\n").trim();
  expect(text.split("\n")).toEqual([
    expect.stringMatching(/^Use of AI by day, from /),
    "  No request of AMC's own chats and tasks falls in this time.",
    "  AMC checked the signature of every record behind these numbers with the key in this folder. To compare that key with one that you wrote down elsewhere, use --expect-monitor."
  ]);
  expect(text).not.toMatch(/Cost:|Not reported does not mean zero/);
});

describe("amc usage in the terminal", () => {
  it.each([false, true])("reports the amount and coverage of a cost (partial %s)", partial => {
    const empty = foldUsageReport([], { since: 0, until: 1, by: "day" }, "signed-rows (unanchored)");
    expect(renderUsageReport(empty)).not.toContain("Web searches and pictures");
    const cost = { ...empty.totals.cost, status: partial ? "partial" as const : "complete" as const,
      estimatedSubtotalUsd: 0.012345, partialRequests: Number(partial), completeRequests: Number(!partial) };
    const totals = { ...empty.totals, cost, requests: 1 };
    const text = renderUsageReport({ ...empty, totals, buckets: [{ ...totals, key: "1970-01-01" }] });
    expect(text).toContain("$0.012345 by the price list of AMC.");
    expect(text).toContain(partial ? "This is not the whole cost. Requests with only a part of their cost: 1." : "This covers every request.");
  });

  it("names the local clock, the practice AI without a cost and the folder key", async () => {
    await runPlainStubSession(ws, "unknown");
    const cli = usageProgram();
    await cli.run(["usage"]);
    expect(cli.logs[0]).toContain("(the clock of this computer)");
    expect(cli.logs[0]).toContain("Cost: none.");
    expect(cli.logs[0]).toContain("with the key in this folder.");
  });

  it("names the pinned monitor and the empty UTC window", async () => {
    const pin = sha256Hex(getPublicKeyPem(ws, "monitor")), cli = usageProgram();
    await cli.run(["usage", "--since", "2000-01-01", "--until", "2000-01-02", "--utc", "--expect-monitor", pin]);
    expect(cli.logs[0]).toContain("(UTC)");
    expect(cli.logs[0]).toContain("with the key that --expect-monitor names.");
    expect(cli.logs[0]).toContain("No request of AMC's own chats and tasks falls in this time.");
  });

  it("prints exactly the indented version two usage report as JSON", async () => {
    await runPlainStubSession(ws, "one");
    const until = Date.now() + 1000;
    const expected = buildUsageReport({ workspace: ws, by: "day", since: 0, until, utc: true });
    const cli = usageProgram();
    await cli.run(["usage", "--since", new Date(0).toISOString(), "--until", new Date(until).toISOString(), "--utc", "--json"]);
    expect(cli.logs).toEqual([JSON.stringify(expected, null, 2)]);
  });

  it.each([false, true])("reports another monitor only on stderr (JSON %s)", async json => {
    const cli = usageProgram();
    await cli.run(["usage", "--expect-monitor", "0".repeat(64), ...(json ? ["--json"] : [])]);
    expect(process.exitCode).toBe(1);
    expect(cli.logs).toEqual([]);
    expect(cli.errors).toEqual(["Usage unavailable: this folder does not use the key that --expect-monitor names, so AMC shows no numbers."]);
  });
});

it("groups long counts and names the verification key after the totals", () => {
  const report = foldUsageReport([], { since: 0, until: 1000, by: "model" }, "signed-rows (unanchored)");
  const bucket = { ...report.totals, key: "desk", requests: 12345, reportedRequests: 1000, unreportedRequests: 11345,
    tokens: { ...report.totals.tokens, inputTokens: { observedTokens: 1234567, reportedRequests: 1000 } } };
  const text = renderUsageReport({ ...report, buckets: [bucket], totals: { ...bucket, key: "Total" } });
  expect(text).toContain("Requests: 12,345. The AI reported its tokens for 1,000 and not for 11,345.");
  expect(text).toContain("Tokens in: 1,234,567 (1,000 requests)");
  expect(text).toMatch(/desk[^]*Requests:[^]*Tokens in:[^]*Cost:[^]*Time for an answer:[^]*Total[^]*Web searches[^]*Not reported/);
  expect(text.split("\n").at(-1)).toContain("--expect-monitor");
});
