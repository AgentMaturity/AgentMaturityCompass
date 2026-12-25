import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegulatoryMonitor, getRegulatoryChanges, DEFAULT_REGULATORY_FEEDS, type FeedFetch } from "../src/compliance/regulatoryAutomation.js";
import * as egress from "../src/residency/checkEgress.js";

const rss = DEFAULT_REGULATORY_FEEDS.find(f => f.type === "rss")!;
const api = DEFAULT_REGULATORY_FEEDS.find(f => f.enabled && f.type === "api")!;
const item = "<item><title>AI guidance</title></item>";
const sample = "<rss><channel>" + item + "</channel></rss>";

describe("automatic source admission", () => {
  let workspace: string;
  beforeEach(() => { workspace = mkdtempSync(join(tmpdir(), "amc-feed-")); });
  afterEach(() => rmSync(workspace, { recursive: true, force: true }));
  it("checks the same workspace and address before transport and preserves egress denials", async () => {
    const error = new Error("STOP BY POLICY");
    const fetchImpl = vi.fn<FeedFetch>();
    const gate = vi.spyOn(egress, "checkScopedEgress").mockImplementation(() => { throw error; });
    try {
      await expect(new RegulatoryMonitor({ workspace: "/test/owned", fetchImpl }).checkFeed({ ...rss })).rejects.toBe(error);
      expect(gate).toHaveBeenCalledWith("/test/owned", "network-tool", rss.url);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally { gate.mockRestore(); }
  });

  it("keeps a valid hash when documents are missing, oversized, incomplete or malformed", async () => {
    const invalid = [
      "", "<html>Maintenance</html>", "<rss></rss>", "<rss><channel></channel></rss>",
      "<!DOCTYPE rss>" + sample, sample + sample, sample.slice(0, -3), sample.replace("AI", "&unknown;"),
      sample.replace("AI", "A".repeat(1_048_577)), sample.replace(item, item.repeat(260)),
      sample.replace(item, "<tag>".repeat(40) + item + "</tag>".repeat(40))
    ];
    for (const [original, bodies] of [[rss, invalid], [api, ["{", "{}", "[]", '{"results":[{}]}', '{"results":true}']]] as const) {
      for (const body of bodies) {
        const feed = { ...original, lastContentHash: "old" };
        const monitor = new RegulatoryMonitor({ workspace, fetchImpl: async () => new Response(body) });
        await expect(monitor.checkFeed(feed), body.slice(0, 30)).rejects.toThrow();
        expect(feed.lastContentHash).toBe("old");
      }
    }
  });

  it("limits decompressed bytes while reading the stream and cancels it on overflow", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(c) { c.enqueue(new Uint8Array(262144)); }, cancel
    });
    const monitor = new RegulatoryMonitor({ workspace, fetchImpl: async () => ({
      ok: true, status: 200, body: stream, text: async () => { throw new Error("unbounded read"); }
    }) });
    await expect(monitor.checkFeed({ ...rss })).rejects.toThrow(/size|limit/i);
    expect(cancel).toHaveBeenCalled();
  });

  it("handles escaped titles without making every incidental 'ai' a match", async () => {
    const body = sample.replace(item, "<item><title>They said hello</title></item><item><title>AI &amp; policy</title></item>");
    const monitor = new RegulatoryMonitor({ workspace, fetchImpl: async () => new Response(body) });
    const result = await monitor.checkFeed({ ...rss, lastContentHash: "old" });
    expect(result.changes.map(c => c.title)).toEqual(["AI & policy"]);
  });

  it("leaves invented or invalid calendar days out of the SDK deadline and urgency calculation", async () => {
    const row = { title: "AI risk assessment", publication_date: "2023-12-01" };
    for (const effective_on of [null, "2027-02-30", "2025-02-29", "2026-08-32", "02/03/27", "2026-13-01"]) {
      const monitor = new RegulatoryMonitor({ workspace, fetchImpl: async () => new Response(JSON.stringify({ results: [{ ...row, effective_on }] })) });
      const change = (await monitor.checkFeed({ ...api, lastContentHash: "old" })).changes[0]!;
      expect(change.effectiveDate).toBeNull();
      expect(monitor.analyzeGap(change, [])).toMatchObject({ daysUntilEffective: null });
      const legacy = { ...change, effectiveDate: Date.now() + 86400000, effectiveDateEstimated: true };
      expect(getRegulatoryChanges([legacy], { upcoming: true })).toEqual([]);
      expect(monitor.analyzeGap(legacy, []).riskLevel).not.toMatch(/high|critical/);
    }
  });

  it("retains the FCA publication day without supplying an unstated time zone", async () => {
    const feed = DEFAULT_REGULATORY_FEEDS.find(f => f.id === "fca-ai-guidance")!;
    const body = sample.replace("</item>", "<pubDate>Tuesday, December 15, 2026 - 07:01</pubDate></item>");
    const monitor = new RegulatoryMonitor({ workspace, fetchImpl: async () => new Response(body) });
    const result = await monitor.checkFeed({ ...feed, lastContentHash: "old" });
    expect(result.changes[0]).toMatchObject({ publishedDate: Date.UTC(2026, 11, 15), publishedDateEstimated: false });
  });

  it("never requests a source marked for manual review or silently follows a different origin", async () => {
    const fetchImpl = vi.fn<FeedFetch>(async () => new Response(null, { status: 302 }));
    const monitor = new RegulatoryMonitor({ workspace, fetchImpl });
    await expect(monitor.checkFeed({ ...DEFAULT_REGULATORY_FEEDS.find(f => !f.enabled)! })).rejects.toThrow(/manual/i);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(monitor.checkFeed({ ...rss })).rejects.toThrow(/302/);
    expect(fetchImpl).toHaveBeenCalledWith(rss.url, expect.objectContaining({ redirect: "error" }));
  });
});
