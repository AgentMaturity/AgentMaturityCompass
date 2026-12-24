import { afterEach, expect, test, vi } from "vitest";
import { sourceReviewCli } from "../../src/compliance/regulatory/watchCli.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";

const LOADED_MS = 120_000;
const originalExit = process.exitCode;
afterEach(() => {
  process.exitCode = originalExit;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanupGovernanceFixtures();
});

function cli(workspace: string) {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  return async (mode: "check" | "review", framework: string, json = false) => {
    output.mockClear();
    errors.mockClear();
    process.exitCode = 0;
    await sourceReviewCli(workspace, mode, { framework, json });
    return { code: process.exitCode, out: output.mock.calls.flat().join("\n"), err: errors.mock.calls.flat().join("\n") };
  };
}

test("offline and manual reviews distinguish missing observations from invalid filters", async () => {
  const { workspace } = governanceFixture();
  const call = cli(workspace);
  const publisher = vi.fn(() => { throw new Error("unexpected request"); });
  vi.stubGlobal("fetch", publisher);
  const missing = await call("review", "GDPR", true);
  expect(missing.code).toBe(2);
  expect(JSON.parse(missing.out)).toMatchObject({ state: "unobserved", attempted: 0, message: expect.stringContaining("regulatory-check") });
  const manual = await call("check", "ISO_42001");
  expect(manual.code).toBe(2);
  expect(manual.out).toContain("Sources for manual review");
  expect(manual.out).toContain("manual-only");
  expect(manual.out).toContain("https://");
  expect(manual.out).not.toContain("Public sources contacted");
  const invalid = await call("review", "unknown");
  expect(invalid).toMatchObject({ code: 1, out: "", err: expect.stringContaining("Choose a listed framework") });
  const error = await call("check", "unknown", true);
  expect(error).toMatchObject({ code: 1, err: "" });
  expect(JSON.parse(error.out)).toMatchObject({ state: "error", reviewRequired: true });
  expect(publisher).not.toHaveBeenCalled();
}, LOADED_MS);

test("only a check contacts the publisher and an overdue comparison requests another review", async () => {
  const { workspace } = governanceFixture();
  const call = cli(workspace);
  const item = (title: string) => "<item><title>" + title + "</title><description>News</description></item>";
  let feed = item("AI framework");
  const publisher = vi.fn(async () => new Response("<rss><channel>" + feed + "</channel></rss>"));
  vi.stubGlobal("fetch", publisher);
  vi.useFakeTimers({ toFake: ["Date"] });
  const first = await call("check", "GDPR");
  expect(first.code).toBe(0);
  expect(first.out).toContain("First reading saved");
  expect(first.out).toContain("Public sources contacted  1");
  expect(first.out).toContain("New matches  0");
  expect(first.out).toMatch(/Signed workspace record  [0-9a-f]{64}/);
  expect((await call("review", "GDPR")).code).toBe(2);
  vi.setSystemTime(Date.now() + 2 * 86_400_000);
  feed += item("AI guidance update");
  const second = await call("check", "GDPR");
  expect(second.code).toBe(0);
  expect(second.out).toContain("GDPR · AI guidance update");
  expect(second.out).toContain("Saved for review  1");
  expect(second.out).toContain("last read");
  expect(second.out).toContain("AMC has not assessed compliance");
  expect((await call("review", "GDPR")).code).toBe(0);
  vi.setSystemTime(Date.now() + 2 * 86_400_000);
  const overdue = await call("review", "GDPR");
  expect(overdue.code).toBe(2);
  expect(overdue.out).toContain("Sources due for a check  1");
  expect(publisher).toHaveBeenCalledTimes(2);
}, LOADED_MS);
