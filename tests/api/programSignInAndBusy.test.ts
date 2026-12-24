import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { preview } from "../../src/a4/reviewedChange.js";
import * as child from "../../src/acp/client/helperProcess.js";
import { helperEnv } from "../../src/acp/client/helperMac.js";
import * as helpers from "../../src/acp/client/helpers.js";
import { reviewMcpExecutable } from "../../src/mcp/mcpExecutablePin.js";
import { endProgramChats } from "../../src/studio/programTasks.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { programStudio } from "../programHarness.js";

/** The sign-in questions of the program page, and what a person reads when AMC cannot answer. The program itself is replaced. */
const LOADED_MS = 120_000;
afterEach(cleanupGovernanceFixtures);

async function studio() {
  const s = await programStudio();
  // The Mac app and its signature are not part of this test: a pinned fixture file stands for the program on every system.
  const enabled = helpers.enabledHelper;
  vi.spyOn(helpers, "enabledHelper").mockImplementation(id => id === "codex" ? helpers.helpers[0] : enabled(id));
  vi.spyOn(helpers, "installation").mockImplementation(() => {
    const pin = reviewMcpExecutable({ command: s.path, cwd: "/", args: [], env: helperEnv(s.home) }, false);
    return pin.kind === "files" ? pin : null;
  });
  const review = async () => {
    const { data } = await s.call("/helpers/codex/review", { digest: helpers.installation()!.executable.sha256 });
    return { reviewId: String(data.reviewId), digest: String(data.digest) };
  };
  return { ...s, review, async close() { await endProgramChats(s.workspace); await s.close(); } };
}

test("asking for the sign-in state never opens a sign-in, and each question uses up its own review", async () => {
  const s = await studio();
  const asked = vi.spyOn(child, "checkSignIn").mockResolvedValue({ signIn: "in", payment: "plan", next: "ready" });
  try {
    const decision = await s.review();
    expect(await s.call("/helpers/codex/status", decision)).toMatchObject({ status: 200, cache: "no-store",
      data: { signIn: "in", payment: "plan", next: "ready" } });
    expect(await s.call("/helpers/codex/login", decision)).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    expect(await s.call("/helpers/codex/login", await s.review())).toMatchObject({ status: 200 });
    expect(asked.mock.calls.map(([access, login]) => [access.workspace, access.pin.executable.path, login]))
      .toEqual([[s.workspace, s.path, false], [s.workspace, s.path, true]]);
  } finally { await s.close(); }
}, LOADED_MS);

test("a person who leaves the page ends the sign-in, and a failure is told without its private words", async () => {
  const s = await studio();
  try {
    const waiting: AbortSignal[] = [];
    const asked = vi.spyOn(child, "checkSignIn").mockImplementation(({ signal }) => new Promise((_, reject) => {
      waiting.push(signal);
      signal.addEventListener("abort", () => reject(new Error("ended")), { once: true });
    }));
    const body = JSON.stringify(await s.review());
    const { origin } = new URL(s.base);
    const page = httpRequest(s.base + "/helpers/codex/login", { method: "POST", headers: { origin, "content-type": "application/json",
      "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": s.person.nativeCsrfToken! } });
    page.on("error", () => { /* this is the page that goes away */ });
    page.end(body);
    await expect.poll(() => waiting.length, { timeout: 30_000 }).toBe(1);
    expect(waiting[0]!.aborted).toBe(false);
    page.destroy();
    await expect.poll(() => waiting[0]!.aborted, { timeout: 30_000 }).toBe(true);

    asked.mockRejectedValue(new Error("spawn failed in " + join(s.home, "private")));
    const failed = await s.call("/helpers/codex/status", await s.review());
    expect(failed).toEqual({ ok: false, status: 503, cache: "no-store", code: "HELPER_UNAVAILABLE", requestId: expect.any(String),
      error: "AMC could not start the program. Open Codex and check your sign-in." });
  } finally { await s.close(); }
}, LOADED_MS);

test("too many open reviews ask the person to wait instead of reviewing the program", async () => {
  const s = await studio();
  try {
    const change = { display: { files: [], warnings: [] }, identities: null, publish: async () => null };
    const other = { workspace: s.workspace, actorId: "other-person", session: randomUUID(), kind: "watch" as const, check() {} };
    for (let n = 0; n < 64; n++) await preview(other, async () => change);
    const digest = helpers.installation()!.executable.sha256;
    expect(await s.call("/helpers/codex/review", { digest })).toMatchObject({ status: 429, code: "BUSY", error: "Wait a few minutes and try again." });
  } finally { await s.close(); }
}, LOADED_MS);
