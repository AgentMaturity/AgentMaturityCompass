import { afterEach, beforeEach, describe, test, expect, vi } from "vitest";
import { runDoctorRules } from "../src/doctor/doctorRules.js";
import { firstRunFixCommands } from "../src/doctor/firstRunPlan.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { defaultActionPolicy, initActionPolicy, verifyActionPolicySignature } from "../src/governor/actionPolicyEngine.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import type { ActionClass } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("doctor rules", () => {
  function makeWorkspace(files?: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "amc-doctor-"));
    const amcDir = join(dir, ".amc");
    mkdirSync(amcDir, { recursive: true });
    if (files) {
      for (const [name, content] of Object.entries(files)) {
        const filePath = join(amcDir, name);
        mkdirSync(join(filePath, ".."), { recursive: true });
        writeFileSync(filePath, content, "utf8");
      }
    }
    return dir;
  }

  test("runDoctorRules returns report structure", async () => {
    const ws = makeWorkspace();
    const report = await runDoctorRules(ws);
    expect(report).toBeDefined();
    expect(report.checks).toBeDefined();
    expect(Array.isArray(report.checks)).toBe(true);
    expect(typeof report.ok).toBe("boolean");
  });

  test("runDoctorRules checks have required fields", async () => {
    const ws = makeWorkspace();
    const report = await runDoctorRules(ws);
    for (const check of report.checks) {
      expect(check.id).toBeDefined();
      expect(check.status).toMatch(/PASS|FAIL|WARN|INFO/);
      expect(check.message).toBeDefined();
    }
  });

  test("runDoctorRules on empty workspace does not crash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-doctor-empty-"));
    const report = await runDoctorRules(dir);
    expect(report).toBeDefined();
    expect(report.checks.length).toBeGreaterThanOrEqual(0);
  });

  test("node-version check passes on current node", async () => {
    const ws = makeWorkspace();
    const report = await runDoctorRules(ws);
    const nodeCheck = report.checks.find((c) => c.id === "node-version");
    if (nodeCheck) {
      expect(nodeCheck.status).toBe("PASS");
    }
  });
});

/**
 * HL-05: `amc doctor` reads control notes only from files that verify (a signed Action Policy, a signed tools.yaml, a
 * hooks.json this machine trusts), warns when a `reviewBy` has passed, and counts controls with no `why` as INFO.
 */
describe("doctor control notes (HL-05)", () => {
  const dirs: string[] = [];
  afterEach(() => { vi.useRealTimers(); while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });
  // The real time, taken once per test: "today" and the doctor run share it, so a midnight between them cannot split them.
  // Past and future dates are far from any real date.
  let now = new Date();
  let today = "";
  beforeEach(() => { now = new Date(); today = now.toISOString().slice(0, 10); });

  function initialized(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-doctor-notes-")));
    dirs.push(dir);
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
    return dir;
  }
  async function doctorAt(dir: string) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try { return await runDoctorRules(dir); } finally { vi.useRealTimers(); }
  }
  const row = (report: Awaited<ReturnType<typeof runDoctorRules>>, id: string) => report.checks.find((check) => check.id === id);
  function noteRules(dir: string, notes: Partial<Record<ActionClass, Record<string, string>>>): void {
    const policy = defaultActionPolicy();
    initActionPolicy(dir, { ...policy, actions: policy.actions.map((rule) => ({ ...rule, ...notes[rule.actionClass] })) });
  }
  function noteTool(dir: string, index: number, notes: Record<string, string>): string {
    const config = defaultToolsConfig();
    initToolsConfig(dir, { tools: { ...config.tools, allowedTools: config.tools.allowedTools.map((tool, at) => at === index ? { ...tool, ...notes } : tool) } });
    return config.tools.allowedTools[index]!.name;
  }

  test("a fresh workspace: its files carry no note, no overdue row, and the reasons row is INFO without a fix", async () => {
    const dir = initialized();
    for (const file of ["tools.yaml", "action-policy.yaml"]) {
      expect(readFileSync(join(dir, ".amc", file), "utf8")).not.toMatch(/^\s*-?\s*(why|source|removeWhen|reviewBy):/m);
    }
    expect(verifyActionPolicySignature(dir).valid).toBe(true);
    expect(loadVerifiedToolsConfigSnapshot(dir).config).not.toBeNull();
    const report = await doctorAt(dir);
    expect(row(report, "control-review-overdue")).toBeUndefined();
    const total = defaultActionPolicy().actions.length + defaultToolsConfig().tools.allowedTools.length;
    expect(row(report, "control-reasons")).toEqual({ id: "control-reasons", status: "INFO",
      message: expect.stringContaining(`${total} of ${total} controls record no reason (why).`) });
    expect(firstRunFixCommands(report).map((fix) => fix.checkId)).not.toContain("control-reasons");
  });

  test("names only the control whose reviewBy is past, not the one due today or later", async () => {
    const dir = initialized();
    noteRules(dir, { DEPLOY: { reviewBy: "2000-01-01", why: "Deploys need a person." } });
    noteTool(dir, 0, { reviewBy: "2999-12-31" });
    writeFileSync(join(dir, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "/usr/bin/true", reviewBy: today }] }] } }));
    const load = loadNativeCommandHooks(dir);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(dir, load.mark);
    const report = await doctorAt(dir);
    const overdue = row(report, "control-review-overdue");
    expect(overdue).toMatchObject({ status: "WARN", message: "1 control is past its review date: action-policy: DEPLOY (2000-01-01)." });
    for (const command of ["amc fix-signatures", "amc tools sign", "amc native-extension hooks trust --sha256"]) expect(overdue?.fixHint).toContain(command);
    const total = defaultActionPolicy().actions.length + defaultToolsConfig().tools.allowedTools.length + 1;
    expect(row(report, "control-reasons")?.message).toContain(`${total - 1} of ${total} controls record no reason (why).`);
  });

  test("names the first five overdue controls and says how many more, with hook handlers by event and position", async () => {
    const dir = initialized();
    const past = { reviewBy: "2000-01-01" };
    noteRules(dir, { READ_ONLY: past, WRITE_LOW: past, WRITE_HIGH: past, DEPLOY: past, SECURITY: past, FINANCIAL: past });
    writeFileSync(join(dir, ".amc", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/bin/true", ...past }] }] } }));
    const load = loadNativeCommandHooks(dir);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(dir, load.mark);
    const message = row(await doctorAt(dir), "control-review-overdue")?.message ?? "";
    expect(message).toMatch(/^7 controls are past their review date: action-policy: READ_ONLY \(2000-01-01\), /);
    expect(message.match(/\(2000-01-01\)/g)).toHaveLength(5);
    expect(message).toMatch(/, and 2 more\.$/);
    expect(message).not.toContain("hooks: Stop #1");
  });

  test("a tools.yaml that does not verify adds nothing, even with a past reviewBy", async () => {
    const dir = initialized();
    const name = noteTool(dir, 0, { reviewBy: "2000-01-01", why: "x" });
    expect(row(await doctorAt(dir), "control-review-overdue")?.message).toContain(`tools: ${name} (2000-01-01)`);
    writeFileSync(join(dir, ".amc", "tools.yaml"), `${readFileSync(join(dir, ".amc", "tools.yaml"), "utf8")}\n# edited\n`);
    const report = await doctorAt(dir);
    expect(row(report, "control-review-overdue")).toBeUndefined();
    const rules = defaultActionPolicy().actions.length;
    expect(row(report, "control-reasons")?.message).toContain(`${rules} of ${rules} controls record no reason (why).`);
  });

  test("an Action Policy that does not verify and a hooks.json this machine does not trust add nothing", async () => {
    const dir = initialized();
    noteRules(dir, { DEPLOY: { reviewBy: "2000-01-01" } });
    writeFileSync(join(dir, ".amc", "action-policy.yaml"), `${readFileSync(join(dir, ".amc", "action-policy.yaml"), "utf8")}\n# edited\n`);
    writeFileSync(join(dir, ".amc", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/bin/true", reviewBy: "2000-01-01" }] }] } }));
    expect(loadNativeCommandHooks(dir).status).toBe("untrusted");
    const report = await doctorAt(dir);
    expect(row(report, "control-review-overdue")).toBeUndefined();
    const tools = defaultToolsConfig().tools.allowedTools.length;
    expect(row(report, "control-reasons")?.message).toContain(`${tools} of ${tools} controls record no reason (why).`);
  });

  test("neither row appears in install mode", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-doctor-notes-install-")));
    dirs.push(dir);
    const ids = (await doctorAt(dir)).checks.map((check) => check.id);
    expect(ids).not.toContain("control-reasons");
    expect(ids).not.toContain("control-review-overdue");
  });
});
