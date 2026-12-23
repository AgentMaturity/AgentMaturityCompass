import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test as run, vi } from "vitest";
import { setUserRoles } from "../src/auth/authApi.js";
import { budgetsPath, loadVerifiedBudgetsConfig, signBudgetsConfig } from "../src/budgets/budgets.js";
import { createFreezeIncident } from "../src/drift/freezeEngine.js";
import * as managed from "../src/managed/managedPolicy.js";
import { setMode } from "../src/mode/mode.js";
import { runtimeFirewallPolicyPath } from "../src/runtime/firewall.js";
import * as trust from "../src/security/workspaceTrust.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { programStudio } from "./programHarness.js";

const test = run.skipIf(process.platform !== "darwin");
afterEach(() => {
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});

test("helper requests use the local account alone and recheck its signed role", async () => {
  const s = await programStudio();
  try {
    const decision = await s.review();
    for (const name of ["authorization", "x-api-key", "x-goog-api-key", "api-key", "x-amc-admin-token", "x-amc-agent-token", "x-amc-lease"]) {
      expect((await s.call("/helpers", undefined, { [name]: "fixture" })).status, name).toBe(403);
    }
    s.current.auth = null;
    expect((await s.call("/helpers")).status).toBe(401);
    s.current.auth = { ...s.person, userId: null };
    expect((await s.call("/helpers")).status).toBeGreaterThanOrEqual(400);
    setUserRoles({ workspace: s.workspace, username: "alice", roles: ["OPERATOR"] });
    s.current.auth = { ...s.person, roles: new Set(["OPERATOR"]), userId: s.alice.userId };
    expect((await s.call("/helpers")).status).toBe(403);
    s.current.auth = s.person;
    setMode(s.workspace, "agent");
    expect((await s.call("/helpers/codex/login", decision)).status).toBe(403);
    expect(s.launches).toEqual([]);
  } finally {
    await s.close();
  }
}, 60000);

test("a decision follows the reviewed workspace directory", async () => {
  const s = await programStudio();
  try {
    const decision = await s.review();
    renameSync(s.workspace, s.workspace + "-old");
    mkdirSync(s.workspace);
    renameSync(join(s.workspace + "-old", ".amc"), join(s.workspace, ".amc"));
    expect((await s.call("/helpers/codex/status", decision)).status).toBeGreaterThanOrEqual(400);
    expect(s.launches).toEqual([]);
  } finally {
    await s.close();
  }
}, 60000);

test("a signed freeze prevents a reviewed launch", async () => {
  const s = await programStudio();
  try {
    const decision = await s.review();
    createFreezeIncident({
      workspace: s.workspace, ruleId: "manual-freeze", previousRunId: "previous", currentRunId: "current",
      deltas: { overallDrop: 0, integrityDrop: 0, correlationDrop: 0, maxLayerDrop: 0 },
      actionClasses: ["NETWORK_EXTERNAL"], reason: "Pause outside calls",
    });
    expect(await s.call("/helpers/codex/status", decision)).toMatchObject({ status: 403, code: "POLICY_BLOCKED", error: expect.stringContaining("is stopped") });
    expect(s.launches).toEqual([]);
  } finally {
    await s.close();
  }
}, 60000);

test("a full daily budget prevents even the next sign-in check", async () => {
  const s = await programStudio();
  try {
    const config = loadVerifiedBudgetsConfig(s.workspace);
    config.budgets.perAgent.default!.daily.maxLlmRequests = 1;
    writeFileSync(budgetsPath(s.workspace), JSON.stringify(config));
    signBudgetsConfig(s.workspace);
    const decision = await s.review();
    const result = await s.call("", { ...decision, helperId: "codex", clientRequestId: randomUUID(), prompt: "First" });
    const path = "/" + result.data.taskId;
    await vi.waitFor(async () => expect((await s.call(path)).data.task.state).toBe("stopped"), { timeout: 15000 });
    expect(await s.call("/helpers/codex/review", { digest: (await s.call("/helpers")).data.helpers[0].digest }))
      .toMatchObject({ status: 403, code: "POLICY_BLOCKED", error: expect.stringContaining("limit for today") });
    expect(s.launches.map(a => a[0])).toEqual(["login", "--version", "exec"]);
  } finally {
    await s.close();
  }
}, 60000);

test("unreadable controls and withdrawn folder trust block sign-in before spawn", async () => {
  const s = await programStudio();
  try {
    const decisions = await Promise.all(Array.from({ length: 4 }, () => s.review()));
    const deny = async (control: string) => expect((await s.call("/helpers/codex/status", decisions.pop())).status, control).toBe(403);
    const policy = vi.spyOn(managed, "loadManagedState").mockReturnValue({ state: "refused", reason: "Unreadable" });
    await deny("managed rules");
    policy.mockRestore();
    for (const file of [runtimeFirewallPolicyPath(s.workspace), budgetsPath(s.workspace)]) {
      mkdirSync(dirname(file), { recursive: true });
      const saved = file + ".saved";
      if (file === budgetsPath(s.workspace)) renameSync(file, saved);
      writeFileSync(file, "{");
      await deny(file);
      renameSync(file, file + ".damaged");
      if (file === budgetsPath(s.workspace)) renameSync(saved, file);
    }
    vi.spyOn(trust, "workspaceTrustVerdict").mockReturnValue({ state: "refused", reason: "Not trusted" }); // keys made here are trusted without a consent
    await deny("folder trust");
    expect(s.launches).toEqual([]);
  } finally {
    await s.close();
  }
}, 60000);
