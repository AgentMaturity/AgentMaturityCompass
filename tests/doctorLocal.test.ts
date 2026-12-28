import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Command } from "commander";
import { companyNetworkCheck } from "../src/doctor/companyNetworkCheck.js";
import { diskSpaceCheck } from "../src/doctor/diskSpaceCheck.js";
import { neverClosedCheck } from "../src/doctor/neverClosedCheck.js";
import { startValuesCheck } from "../src/doctor/startValuesCheck.js";
import { possibleRepairs, repair, secretFilesCheck } from "../src/doctor/doctorRepairs.js";
import { helpReport, withoutSecrets } from "../src/doctor/helpReport.js";
import { tryFirewallExamples } from "../src/runtime/firewallExamples.js";
import { registerComputerCommands } from "../src/cli-computer-commands.js";

const io = vi.hoisted(() => ({
  saved: vi.fn(),
  open: vi.fn(),
  left: vi.fn(),
  rotate: vi.fn(),
  policy: vi.fn(),
  decide: vi.fn(),
  newer: vi.fn(),
  leaving: vi.fn()
}));
vi.mock("../src/net/networkFile.js", () => ({ readSavedNetwork: io.saved, proxyFromSettings: () => false }));
vi.mock("../src/ledger/neverClosedPart.js", () => ({ hasNeverClosedPart: io.open }));
vi.mock("../src/managed/managedPolicy.js", () => ({ loadManagedState: () => ({ state: "active" }) }));
vi.mock("../src/settings/startValues.js", () => ({ startValuesLeftOut: io.left }));
vi.mock("../src/doctor/secretFileChecks.js", () => ({ adminTokenCheck: () => ({ status: "FAIL" }) }));
vi.mock("../src/studio/adminToken.js", () => ({ rotateAdminToken: io.rotate }));
vi.mock("../src/studio/studioState.js", () => ({ studioLogsDir: (dir: string) => dir }));
vi.mock("../src/doctor/doctorRules.js", () => ({
  runDoctorRules: async () => ({
    checks: [
      { id: "ok", status: "PASS" },
      { id: "failed", status: "FAIL", message: "token=sample-secret" },
      { id: "warn", status: "WARN", message: "restart" }
    ]
  })
}));
vi.mock("../src/runtime/firewall.js", () => ({
  inspectRuntimeFirewallPolicy: io.policy,
  nextRuntimeFirewallPolicy: (_: unknown, levels: unknown) => levels,
  evaluateRuntimeFirewall: io.decide
}));
vi.mock("../src/computer/newerVersion.js", () => ({ newerVersion: io.newer, newestBeside: vi.fn() }));
vi.mock("../src/computer/leaving.js", () => ({ leaving: io.leaving, inMegabytes: () => "1 MB" }));
const root = process.env.AMC_HOME!;
const temp = () => mkdtempSync(join(root, "doctor-"));
const exit = process.exitCode;
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = exit;
});

test("doctor lists only problems, redacts support text and limits the log tail", async () => {
  const dir = temp();
  expect(await helpReport(dir)).toContain("There is no log.");
  writeFileSync(
    join(dir, "studio.log"),
    ["oldest", ...Array.from({ length: 199 }, (_, i) => String(i)), "password: hidden-data"].join("\n")
  );
  const report = await helpReport(dir, new Date(0));
  expect(report).toContain("1970-01-01 00:00 UTC");
  expect(report).toContain("Rows of the check: 3. To look at: 2.");
  expect(report).toContain("WARN warn: restart");
  expect(report).not.toMatch(/oldest|hidden-data|sample-secret|PASS/);
  const text = withoutSecrets(homedir() + "/work\x1b[2J\npat@example.org\n" + "x".repeat(2001));
  expect(text).toContain("~/work");
  expect(text).toContain("[cut]");
  expect(text).not.toMatch(/example.org|\x1b/);
  const other = temp();
  symlinkSync(join(dir, "studio.log"), join(other, "studio.log"));
  expect(await helpReport(other)).toContain("There is no log.");
});

test("repairs affect selected files only and a failed rotation is reported", () => {
  const dir = temp(),
    amc = join(dir, ".amc"),
    file = join(amc, "license.key");
  expect(possibleRepairs(dir)).toEqual([]);
  mkdirSync(amc);
  writeFileSync(file, "fixture");
  chmodSync(file, 0o644);
  symlinkSync("license.key", join(amc, "local-vault-passphrase"));
  expect(secretFilesCheck(dir)?.message).toContain("license.key");
  expect(possibleRepairs(dir).map((s) => s.id)).toEqual(expect.arrayContaining(["gitignore", "secrets-1", "start-pass"]));
  io.rotate.mockImplementationOnce(() => {
    throw new Error("locked");
  });
  expect(repair(dir, ["start-pass"])).toMatchObject([{ done: false }]);
  expect(statSync(file).mode & 0o777).toBe(0o644);
  expect(repair(dir, ["gitignore", "secrets-1"])).toMatchObject([{ done: true }, { done: true }]);
  expect(readFileSync(join(amc, ".gitignore"), "utf8")).toContain("license.key");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(secretFilesCheck(dir)).toBeNull();
});

test.each([
  [99, "FAIL", "99 MB"],
  [100, "WARN", "100 MB"],
  [1024, "PASS", "1.0 GB"],
  [10240, "PASS", "10 GB"]
] as const)("disk space at %i MB", (free, status, room) => {
  expect(diskSpaceCheck(root, {}, () => free)).toMatchObject({ status, message: expect.stringContaining(room) });
  expect(diskSpaceCheck(root, { AMC_MIN_FREE_DISK_MB: String(free) }, () => free).status).toBe("PASS");
  expect(diskSpaceCheck(join(root, "absent"), {}).status).toBe("INFO");
});

test("network guidance distinguishes invalid, saved and shell proxy choices", () => {
  io.saved.mockReturnValue({ problem: null, settings: { proxy: null } });
  expect(companyNetworkCheck(root, {}).message).toContain("directly");
  expect(companyNetworkCheck(root, { HTTPS_PROXY: "wrong address" }).status).toBe("FAIL");
  expect(companyNetworkCheck(root, { HTTPS_PROXY: "http://proxy.example.org:8080" }).message).toContain("HTTPS_PROXY");
  io.saved.mockReturnValue({ problem: "bad file" });
  expect(companyNetworkCheck(root, {})).toMatchObject({ status: "WARN", message: expect.stringContaining("bad file") });
  io.saved.mockReturnValue({ problem: null, settings: { proxy: "http://proxy.example.org:8080" } });
  expect(companyNetworkCheck(root, {}).message).toContain("pages go through");
});

test("an open record stops chats while unknown start settings are warnings", () => {
  io.open.mockReturnValueOnce(false).mockReturnValue(true);
  io.left.mockReturnValueOnce([]).mockReturnValue(["a", "b"]);
  expect(neverClosedCheck(root)).toBeNull();
  expect(startValuesCheck()).toBeNull();
  expect(neverClosedCheck(root)).toMatchObject({ status: "FAIL", message: expect.stringContaining("starts no chat") });
  expect(startValuesCheck()).toMatchObject({ status: "WARN", message: expect.stringContaining("a, b") });
});

test("firewall examples evaluate blocking without recording or changing the signed mode", () => {
  io.policy.mockReturnValueOnce({ integrity: "invalid", reason: "bad signature" }).mockReturnValue({ policy: { mode: "observe" } });
  io.decide.mockImplementation(({ content }: { content: string }) =>
    content.length > 128 ? { action: "block", riskScore: 90 } : { action: "allow", riskScore: 0 }
  );
  expect(() => tryFirewallExamples(root)).toThrow("bad signature");
  expect(io.decide).not.toHaveBeenCalled();
  const result = tryFirewallExamples(root, { rules: { maxPayloadChars: 128 } });
  expect(result.mode).toBe("observe");
  expect(result.examples.find((x) => x.id === "long")).toMatchObject({ action: "block", risk: 90 });
  expect(result.examples.find((x) => x.id === "plain")?.action).toBe("allow");
  for (const [request] of io.decide.mock.calls) expect(request).toMatchObject({ record: false, policy: { mode: "block" } });
});

test("update explains backup and uninstall prints steps without removing a folder", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = async (...args: string[]) => {
    const program = new Command();
    registerComputerCommands(program);
    await program.parseAsync(args, { from: "user" });
  };
  io.newer
    .mockResolvedValueOnce({ newer: false, here: "1" })
    .mockResolvedValue({ newer: true, here: "1", newest: "2", get: { says: "Update", run: "upgrade" } });
  await run("update");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("no newer"));
  await run("update");
  expect(log).toHaveBeenLastCalledWith(expect.stringMatching(/backup create[\s\S]*upgrade/));
  await run("update", "--json");
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ newest: "2" });
  io.leaving
    .mockReturnValueOnce({ steps: [], folders: [] })
    .mockReturnValue({ steps: [{ title: "Save", text: "Make a copy", run: "backup" }], folders: [{ what: "data", path: root }] });
  await run("uninstall");
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining("no workspace"));
  await run("uninstall");
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining(root));
  await run("changelog");
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^AMC \d+\./));
});
