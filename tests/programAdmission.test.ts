import { copyFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test as run, vi } from "vitest";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import * as processes from "../src/exec/processTree.js";
import { programStudio } from "./programHarness.js";

const test = run.skipIf(process.platform !== "darwin");

afterEach(() => {
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
test("only a reviewed executable can report its own sign-in, with a single-use decision", async () => {
  const studio = await programStudio();
  const { call, path, launches, verified } = studio;
  try {
    const result = await call("/helpers");
    expect(result).toMatchObject({ status: 200, cache: "no-store" });
    expect(result.data.helpers).toHaveLength(7);
    expect(result.data.helpers.filter((h: { enabled: boolean }) => h.enabled)).toMatchObject([
      { id: "codex", path, signIn: "unknown" },
    ]);
    const decision = await studio.review();
    expect(launches).toEqual([]);
    expect(await call("/helpers/codex/status", decision)).toMatchObject({ data: { signIn: "in", payment: "plan", next: "ready" } });
    expect(await call("/helpers/codex/status", decision)).toMatchObject({ status: 409 });
    const changed = await studio.review();
    copyFileSync("/bin/cat", path);
    expect(await call("/helpers/codex/login", changed)).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    expect(launches).toEqual([["login", "status"]]);
    writeFileSync(path, "#!/bin/sh\nexit 1");
    expect((await call("/helpers")).data.helpers[0].enabled).toBe(false);
    const link = join(studio.home, "link");
    symlinkSync("/bin/cat", link);
    verified.mockReturnValue({ path: link, home: studio.home, current: () => true });
    expect((await call("/helpers")).data.helpers[0].enabled).toBe(false);
    verified.mockReturnValue(null);
    expect((await call("/helpers")).data.helpers[0].enabled).toBe(false);
    for (const id of ["claude-code", "opencode", "grok", "antigravity", "copilot", "kimi"]) {
      for (const verb of ["review", "status", "login"])
        expect(await call("/helpers/" + id + "/" + verb, verb === "review" ? { digest: decision.digest } : decision)).toMatchObject({
          status: 403,
          code: "HELPER_DISABLED",
        });
    }
  } finally {
    await studio.close();
  }
}, 60000);
test("requires a direct, current local account, native CSRF and trusted writable workspace", async () => {
  const studio = await programStudio();
  const { current, call, person } = studio;
  try {
    for (const other of [
      { isAdmin: true },
      { thisComputer: true },
      { userId: "local-demo" },
      { roles: new Set(["OPERATOR"]) },
      { roles: new Set(["AGENT", "OWNER"]) },
      { agentId: "default" },
      { sessionAuthSource: "WORKSPACE_ROUTER" },
    ]) {
      current.auth = { ...person, ...other } as typeof person;
      expect((await call("/helpers")).status).toBe(403);
    }
    current.auth = person;
    vi.stubEnv("AMC_EVALUATED_AGENT", "1");
    expect((await call("/helpers")).status).toBe(403);
    vi.stubEnv("AMC_EVALUATED_AGENT", "");
    const denied: Record<string, string>[] = [
      { forwarded: "for=localhost" },
      { "x-forwarded-host": "localhost" },
      { origin: "https://other.test" },
    ];
    for (const headers of denied) expect((await call("/helpers", undefined, headers)).status).toBe(403);
    const decision = await studio.review();
    expect((await call("/helpers/codex/status", decision, { "x-amc-native-csrf": "" })).status).toBe(403);
    current.auth = { ...person, userId: studio.alice.userId };
    expect((await call("/helpers/codex/status", decision)).status).toBe(409);
    current.auth = person;
    current.writable = false;
    expect((await call("/helpers")).status).toBe(403);
    current.writable = true;
    writeFileSync(join(studio.workspace, ".amc/hooks.json"), "{}");
    expect((await call("/helpers/codex/status", decision)).status).toBe(403);
    expect(studio.launches).toEqual([]);
  } finally {
    await studio.close();
  }
}, 60000);

test("an uncertain process group does not confirm sign-in", async () => {
  const studio = await programStudio();
  try {
    const decision = await studio.review();
    vi.spyOn(processes, "ownProcessGroup").mockReturnValue({ observe: () => undefined, signal: () => {}, stopRequested: false });
    vi.spyOn(processes, "waitForTreeExit").mockResolvedValue(false);
    expect(await studio.call("/helpers/codex/status", decision)).toMatchObject({
      status: 503, code: "HELPER_UNAVAILABLE", error: expect.stringContaining("could not confirm"),
    });
  } finally {
    await studio.close();
  }
}, 60000);
