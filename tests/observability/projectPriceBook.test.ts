import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import {
  savePriceBook,
  quoteProjectUsage,
  reconcileProjectUsage,
  type UsageCharge,
} from "../../src/observability/projectPriceBook.js";

it("prices exact provider/model, pins intraday revisions, keeps zero, unknown and source-reported charges distinct", () => {
  const w = mkdtempSync(join(tmpdir(), "amc-rates-"));
  try {
    const r = {
      provider: "provider",
      model: "basic",
      currency: "USD",
      effectiveMs: 1,
      inputPerMillion: "2",
      outputPerMillion: "4",
      cacheReadPerMillion: "0.5",
    };
    const rows = [
      r,
      { ...r, effectiveMs: 2, outputPerMillion: "10" },
      { ...r, model: "basic-mini", outputPerMillion: "0.500000001" },
    ];
    const save = (rates: typeof rows) =>
      savePriceBook(w, {
        schema: "amc.price-book/v1",
        project: "help",
        source: "fixture contract",
        rates,
      }).revision;
    const old = save(rows);
    const usage: UsageCharge = {
      project: "help",
      attemptId: "first",
      provider: "provider",
      model: "basic",
      atMs: 1,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 4,
      reasoningTokens: 3,
    };
    expect(quoteProjectUsage(w, old, usage)).toMatchObject({
      basis: "estimated",
      amountUsd: "0.000094",
    });
    expect(
      quoteProjectUsage(w, old, { ...usage, model: "basic-mini" }).amountUsd
    ).toBe("0.00002400000002");
    expect(quoteProjectUsage(w, old, { ...usage, atMs: 2 }).amountUsd).toBe(
      "0.000214"
    );
    const newer = save([{ ...r, outputPerMillion: "99" }]);
    expect(newer).not.toBe(old);
    expect(quoteProjectUsage(w, old, usage).amountUsd).toBe("0.000094");
    const zero = {
      ...usage,
      attemptId: "second",
      reportedAmount: "0",
      currency: "USD",
    };
    expect(quoteProjectUsage(w, old, zero)).toMatchObject({
      basis: "reported",
      amountUsd: "0",
    });
    const unknown = { ...usage, attemptId: "third", model: "basic-other" };
    for (const wrong of [
      unknown,
      { ...zero, currency: undefined },
      { ...usage, outputTokens: undefined },
      { ...usage, reasoningTokens: 40 },
    ])
      expect(quoteProjectUsage(w, old, wrong)).toMatchObject({
        basis: "unknown",
        amountUsd: null,
      });
    expect(
      reconcileProjectUsage(w, old, "help", [usage, zero, unknown, usage])
    ).toMatchObject({
      attempts: 3,
      duplicates: 1,
      unknown: 1,
      estimatedSubtotalUsd: "0.000094",
      reportedSubtotalUsd: "0",
    });
    const correction = { ...usage, reportedAmount: "0.005", currency: "USD" };
    for (const rows of [
      [usage, correction, usage],
      [correction, usage, usage],
    ]) {
      expect(reconcileProjectUsage(w, old, "help", rows)).toMatchObject({
        attempts: 1,
        updates: 1,
        duplicates: 1,
        reportedSubtotalUsd: "0.005",
        estimatedSubtotalUsd: "0",
        unknown: 0,
      });
    }
    expect(() =>
      reconcileProjectUsage(w, old, "help", [
        correction,
        { ...correction, reportedAmount: "1" },
      ])
    ).toThrow(/conflict/i);
    expect(() =>
      reconcileProjectUsage(w, old, "help", [usage, { ...usage, atMs: 3 }])
    ).toThrow(/conflict/i);
    expect(() => reconcileProjectUsage(w, old, "other", [])).toThrow();
  } finally {
    rmSync(w, { recursive: true, force: true });
  }
});
