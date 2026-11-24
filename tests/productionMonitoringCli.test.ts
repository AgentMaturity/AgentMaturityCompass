import { Command } from "commander";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { registerLifecycleGovernanceCommands } from "../src/cli-lifecycle-governance-commands.js";
import { admitNativeUpdate } from "../src/lifecycle/admitNativeUpdate.js";
import { manifestDigest } from "../src/lifecycle/versionManifest.js";
import { SessionService } from "../src/session/sessionService.js";
import { canonicalize } from "../src/utils/json.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { cleanupGovernanceFixtures, governanceFixture, loginAs } from "./governor/governanceFixture.js";
import { manifest } from "./lifecycle/lifecycleFixture.js";

const scratch: string[] = [];

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-monitoring-cli-")));
  scratch.push(dir);
  vi.stubEnv("AMC_HOME", join(dir, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  return dir;
}

function commands(): Command {
  const cli = new Command().exitOverride();
  registerLifecycleGovernanceCommands(cli.command("lifecycle"), () => "default", cli.command("audit"));
  return cli;
}

afterEach(() => {
  cleanupGovernanceFixtures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("registers update commands and post-market reporting alongside existing commands", () => {
  const cli = commands();
  const lifecycle = cli.commands.find(command => command.name() === "lifecycle");
  const audit = cli.commands.find(command => command.name() === "audit");
  const monitoring = audit?.commands.find(command => command.name() === "monitoring");
  expect(lifecycle?.commands.map(command => command.name())).toEqual(["transition", "reassessments", "update-status", "update-policy"]);
  expect(monitoring?.commands.map(command => command.name())).toEqual(["report", "verify"]);
});

it("refuses impossible UTC dates and reversed reporting windows", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const run = (since: string, until: string) => commands().parseAsync([
    "audit", "monitoring", "report", "--agent", "default", "--since", since, "--until", until,
  ], { from: "user" });

  await run("2026-02-30", "2026-03-02");
  expect(process.exitCode).toBe(1);
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("--since must be a real UTC date"));

  await run("2026-03-02T08:00:00+01:00", "2026-03-02T07:00:00Z");
  expect(process.exitCode).toBe(1);
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("--until must be later than --since"));
});

it("refuses an output path outside the workspace and rejects a non-JSON destination", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const run = (out: string) => commands().parseAsync([
    "audit", "monitoring", "report", "--agent", "default", "--since", "2026-03-01", "--until", "2026-03-02", "--out", out,
  ], { from: "user" });
  await run("../outside.json");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("path escapes the workspace"));
  await run("example.html");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("--out must name a new .json file"));
});

it("checks that the output is a new contained regular path before signing", async () => {
  const dir = workspace();
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  writeFileSync(join(dir, "existing.html"), "keep me");
  symlinkSync("existing.html", join(dir, "linked.json"));
  const run = (out: string) => commands().parseAsync([
    "audit", "monitoring", "report", "--agent", "default", "--since", "2026-03-01", "--until", "2026-03-02", "--out", out,
  ], { from: "user" });
  await run("existing.json");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("destination already exists"));
  await run("linked.json");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("is a symlink"));
  expect(readFileSync(join(dir, "existing.html"), "utf8")).toBe("keep me");
});

it("exports canonical JSON and HTML and checks the signature from the command line", async () => {
  const dir = workspace();
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = (...args: string[]) => commands().parseAsync(["audit", "monitoring", ...args], { from: "user" });
  await run("report", "--agent", "default", "--since", "2026-03-01", "--until", "2026-03-02", "--out", "reports/test.json", "--json");
  const path = join(dir, "reports", "test.json");
  const bytes = readFileSync(path, "utf8");
  const signed = JSON.parse(bytes) as { report: { agentId: string } };
  expect(bytes).toBe(canonicalize(signed));
  expect(output).toHaveBeenLastCalledWith(bytes);
  expect(readFileSync(join(dir, "reports", "test.html"), "utf8")).toMatch(/post-market monitoring report/i);
  await run("verify", "reports/test.json", "--json");
  expect(output).toHaveBeenLastCalledWith('{"ok":true}');
  writeFileSync(path, canonicalize({ ...signed, report: { ...signed.report, agentId: "altered" } }));
  await run("verify", "reports/test.json", "--json");
  expect(output).toHaveBeenLastCalledWith('{"ok":false}');
  expect(process.exitCode).toBe(1);
});

it("shows the status when no update policy is installed, and requires a token to request approval", async () => {
  workspace();
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const run = (...args: string[]) => commands().parseAsync(["lifecycle", "update-status", ...args], { from: "user" });
  await run("--json");
  const line = output.mock.calls.at(-1)?.[0] as string;
  expect(JSON.parse(line)).toMatchObject({ agentId: "default", observedAt: null, versionDigest: null,
    lastApprovedVersionDigest: null, required: "No update policy is installed.", missing: null });
  await run("--request");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("--request needs --session-token-file"));
});

it("installs a signed policy and requests approval of the verified observed digest", async () => {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const fixture = governanceFixture(), workspace = fixture.workspace;
  const { tokenFile } = loginAs(workspace, "cli-update-owner", ["OWNER"]);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = (...args: string[]) => commands().parseAsync(["lifecycle", ...args], { from: "user" });
  const yaml = "schema: amc.a4-update-policy/v2\nchannel: null\nversionPin: null\napprovalRequired: true\nwindows: null\nautoRollbackOn: []\nenforcement: block\n";
  writeFileSync(join(workspace, "block.yaml"), yaml);
  await run("update-policy", "--file", "block.yaml", "--session-token-file", tokenFile);
  expect(output).toHaveBeenLastCalledWith(expect.stringContaining("Installed signed update policy"));
  const current = manifest();
  const session = new SessionService(workspace);
  session.open({ agentId: current.agentId, harnessVersion: current.harnessVersion, compositionDigest: current.compositionDigest, policyDigest: current.policyDigest });
  expect(() => admitNativeUpdate({ workspace, agentId: current.agentId, nowTs: Date.now(), manifest: () => current,
    record: input => session.recordProjectedEvidence(input) })).toThrow(/approve this exact agent version/);
  session.close({ reason: "failed" });
  await run("update-status");
  expect(output).toHaveBeenLastCalledWith(expect.stringContaining(`Last observed version ${manifestDigest(current)}`));
  await run("update-status", "--request", "--session-token-file", tokenFile, "--json");
  const requested = JSON.parse(output.mock.calls.at(-1)?.[0] as string);
  expect(requested).toMatchObject({ versionDigest: manifestDigest(current), approval: { agentId: current.agentId, requestBindingDigest: expect.any(String) } });
});
