import { Command } from "commander";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sha256Hex } from "../../src/utils/hash.js";
import type { CostRecord } from "../../src/observability/costTracker.js";
import { registerProjectPriceCommands } from "../../src/observability/projectPriceCli.js";
import { reconcileProjectInvoice } from "../../src/observability/projectInvoice.js";
import {
  governanceFixture,
  cleanupGovernanceFixtures,
  loginAs,
  AGENT,
} from "../governor/governanceFixture.js";

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
const from = 1_000,
  until = 2_000;
function setup() {
  const { workspace } = governanceFixture();
  const options = {
    project: "support",
    agent: AGENT,
    sessionTokenFile: loginAs(workspace, "invoice-owner", ["OWNER"]).tokenFile,
    fx: join(workspace, "fx.json"),
  };
  const statement = join(workspace, "invoice.json");
  const writeFx = (rates: unknown[]) =>
    writeFileSync(
      options.fx,
      JSON.stringify({
        schema: "amc.invoice-fx/v1",
        source: "fixture-rates",
        rates,
      })
    );
  const writeStatement = (lines: unknown[], extra = {}) =>
    writeFileSync(
      statement,
      JSON.stringify({
        schema: "amc.itemized-invoice/v1",
        id: "feb",
        agentId: AGENT,
        projectId: "support",
        provider: "engine",
        fromMs: from,
        untilMs: until,
        complete: true,
        lines,
        ...extra,
      })
    );
  const cost = (
    id: string,
    costUsd: number | null,
    extra: Partial<CostRecord> = {}
  ): CostRecord => ({
    id,
    traceId: id,
    agentId: AGENT,
    projectId: "support",
    ts: from + 100,
    billingVersion: 2,
    model: "chat",
    provider: "engine",
    durationMs: 1,
    totalTokens: 1,
    promptTokens: 1,
    completionTokens: 0,
    status: "ok",
    costUsd,
    costSource: costUsd === null ? "unknown" : "reported",
    ...extra,
  });
  const directory = join(workspace, ".amc/agents", AGENT, "costs");
  mkdirSync(directory, { recursive: true });
  const store = (rows: CostRecord[], retainedFromMs = 0) => {
    const text = JSON.stringify(rows);
    writeFileSync(join(directory, "cost_records.json"), text);
    writeFileSync(
      join(directory, "cost_coverage.json"),
      JSON.stringify({
        schema: "amc.watch.cost-coverage/v2",
        agentId: AGENT,
        recordsSha256: sha256Hex(text),
        evictedFamilies: Buffer.alloc(8192).toString("base64"),
        retainedFromMs,
      })
    );
  };
  writeFx([]);
  return {
    workspace,
    options,
    statement,
    writeFx,
    writeStatement,
    cost,
    store,
    run: () => reconcileProjectInvoice(workspace, statement, options),
  };
}
const line = (
  id: string,
  receiptId: string | null,
  amount: string | null,
  currency: string | null = "USD",
  atMs = from
) => ({ id, receiptId, amount, currency, atMs });
const fx = (fromMs: number, untilMs: number, usdPerUnit: string) => ({
  currency: "EUR",
  fromMs,
  untilMs,
  usdPerUnit,
});
it("uses the public prices command to reconcile itemized charges, credits, precise FX, duplicates, zero and offsetting differences", async () => {
  const f = setup();
  process.chdir(f.workspace);
  f.store([
    f.cost("mixed", 0.25),
    f.cost("tiny", 1e-12),
    f.cost("zero", 0),
    f.cost("less", -0.01),
    f.cost("more", 0.01),
    f.cost("unrelated", 77, { projectId: "elsewhere" }),
    f.cost("other vendor", 90, { provider: "other" }),
  ]);
  f.writeFx([fx(from, 1500, "1.25"), fx(1500, until, "2.50")]);
  const refund = line("refund", "mixed", "-0.1", "EUR", 1500),
    zero = line("zero", "zero", "0");
  f.writeStatement([
    line("charge", "mixed", "0.4", "EUR", 1499),
    refund,
    refund,
    zero,
    line("micro", "tiny", "0.0000000000004", "EUR", 1501),
    line("less", "less", "-0.02"),
    line("more", "more", "0.02"),
  ]);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const app = new Command().exitOverride();
  registerProjectPriceCommands(app.command("observe"));
  await app.parseAsync([
    "node",
    "amc",
    "observe",
    "prices",
    "invoice",
    f.statement,
    "--project",
    "support",
    "--agent",
    AGENT,
    "--fx",
    f.options.fx,
    "--session-token-file",
    f.options.sessionTokenFile,
  ]);
  const report = JSON.parse(output.mock.lastCall![0]);
  expect(report).toMatchObject({
    state: "differences",
    comparedCount: 5,
    periodDeltaUsd: "0",
    duplicateLineCount: 1,
    comparedInvoiceUsd: "0.250000000001",
    comparedReportedUsd: "0.250000000001",
    invoiceSha256: sha256Hex(readFileSync(f.statement)),
    fxSha256: sha256Hex(readFileSync(f.options.fx)),
  });
  expect(report.lines).toContainEqual(
    expect.objectContaining({
      id: "refund",
      amountUsd: "-0.25",
      fxFromMs: 1500,
    })
  );
  expect(report.receipts).toContainEqual(
    expect.objectContaining({
      receiptId: "tiny",
      state: "matched",
      reportedUsd: "0.000000000001",
    })
  );
  expect(JSON.stringify(report)).not.toMatch(/unrelated|other vendor/);
});

it("preserves unknowns and refuses a full-period delta for incomplete statements, ambiguous mapping or lost receipts", () => {
  const f = setup();
  const line1 = line("charge", "one", "1");
  f.writeStatement([
    line1,
    line("noRate", "zero", "1", "EUR"),
    line("unmapped", null, "1"),
    line("missing", "absent", null, null),
  ]);
  f.store([
    f.cost("one", 1),
    f.cost("zero", 0),
    f.cost("estimate", 3, { costSource: "estimated" }),
    f.cost("sensitive", 10, { projectId: undefined }),
  ]);
  expect(f.run()).toMatchObject({
    state: "incomplete",
    periodDeltaUsd: null,
    coverage: { unscopedReceipts: 1 },
    unmappedLineIds: ["unmapped"],
    comparedCount: 1,
  });
  expect(f.run().receipts).toContainEqual(
    expect.objectContaining({
      receiptId: "zero",
      state: "invoice-amount-unavailable",
      deltaUsd: null,
    })
  );
  expect(JSON.stringify(f.run())).not.toContain("sensitive");
  f.writeStatement([line1]);
  f.store([f.cost("one", 1)], from + 1);
  expect(f.run()).toMatchObject({
    state: "incomplete",
    periodDeltaUsd: null,
    comparedCount: 1,
  });
  f.store([f.cost("one", 1)]);
  f.writeStatement([line1], { complete: false });
  expect(f.run()).toMatchObject({ state: "incomplete", periodDeltaUsd: null });
  f.writeStatement([line1]);
  expect(f.run()).toMatchObject({ state: "matched", periodDeltaUsd: "0" });
  f.store([f.cost("one", 0, { costSource: "estimated" })]);
  expect(f.run().receipts[0]).toMatchObject({
    state: "receipt-incomplete",
    reportedUsd: null,
  });
  f.store([]);
  f.writeStatement([]);
  expect(f.run()).toMatchObject({ state: "no-activity", periodDeltaUsd: "0" });
});

it("rejects unauthorized readers, changed scope, conflicting statement lines, overlapping rates and out-of-window service dates", () => {
  const f = setup(),
    first = line("n", "one", "0");
  f.store([]);
  f.writeStatement([]);
  expect(() =>
    reconcileProjectInvoice(f.workspace, f.statement, {
      ...f.options,
      sessionTokenFile: loginAs(f.workspace, "invoice-op", ["OPERATOR"])
        .tokenFile,
    })
  ).toThrow(/owner/);
  expect(() =>
    reconcileProjectInvoice(f.workspace, f.statement, {
      ...f.options,
      project: "foreign",
    })
  ).toThrow(/scope|selected/);
  f.writeStatement([first, { ...first, amount: "3" }]);
  expect(f.run).toThrow(/Conflicting/);
  f.writeStatement([line("late", "one", "3", "USD", until)]);
  expect(f.run).toThrow(/outside/);
  f.writeStatement([first]);
  f.writeFx([fx(0, 1500, "1.25"), fx(1499, until, "1.26")]);
  expect(f.run).toThrow(/Overlapping/);
  f.writeFx([fx(0, until, "0")]);
  expect(f.run).toThrow(/positive/);
  f.writeStatement([line("bad", "one", "0.0000000000000000001")]);
  expect(f.run).toThrow();
});
