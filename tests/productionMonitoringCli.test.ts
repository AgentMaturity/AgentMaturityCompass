import { Command } from "commander";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { getApprovalInboxItem } from "../src/approvals/approvalInbox.js";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { registerLifecycleGovernanceCommands } from "../src/cli-lifecycle-governance-commands.js";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { showHarness } from "../src/harness/harnessCli.js";
import { buildHarnessRecord, harnessDigest, workspaceHarnessDigest } from "../src/harness/harnessRecord.js";
import * as ledgerVerification from "../src/ledger/ledgerVerification.js";
import { admitNativeUpdate } from "../src/lifecycle/admitNativeUpdate.js";
import * as updateEvidenceReader from "../src/lifecycle/updateEvidenceReader.js";
import { manifestDigest } from "../src/lifecycle/versionManifest.js";
import { SessionService } from "../src/session/sessionService.js";
import { canonicalize } from "../src/utils/json.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { AUDITOR, OWNER, cleanupGovernanceFixtures, decideBound, governanceFixture, loginAs } from "./governor/governanceFixture.js";
import { manifest } from "./lifecycle/lifecycleFixture.js";

const scratch: string[] = [];

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-monitoring-cli-")));
  scratch.push(dir);
  vi.stubEnv("AMC_HOME", join(dir, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", `${dir}-checkpoints`);
  scratch.push(`${dir}-checkpoints`);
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
  // HP-42 part 2 registers canary, drift and shadow under audit monitoring, ahead of report and verify.
  expect(monitoring?.commands.map(command => command.name())).toEqual(["canary", "drift", "shadow", "report", "verify"]);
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
  const other = workspace();
  writeFileSync(join(other, "copied.json"), bytes);
  await run("verify", "copied.json", "--json");
  expect(output).toHaveBeenLastCalledWith('{"ok":false}');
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
  await expect(run("--request")).rejects.toMatchObject({ code: "commander.optionMissingArgument" });
  await run("--request", "a-session");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("--request needs --session-token-file"));
});

function recordRefusedVersion(workspace: string, current: ReturnType<typeof manifest>, hookChange?: boolean): string {
  const session = new SessionService(workspace);
  session.open({ agentId: current.agentId, harnessVersion: current.harnessVersion, compositionDigest: current.compositionDigest, policyDigest: current.policyDigest });
  const currentHarness = showHarness(workspace, current.agentId).record;
  const record = buildHarnessRecord({ ...currentHarness, workspace: { ...currentHarness.workspace,
    hooks: { active: true, status: "trusted", trustMark: (hookChange ? "a" : "b").repeat(64) } } });
  const digest = harnessDigest(record);
  const meta = { auditType: "HARNESS_RECORD", record, harnessDigest: digest, workspaceDigest: workspaceHarnessDigest(record) };
  session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta });
  expect(() => admitNativeUpdate({ workspace, agentId: current.agentId, nowTs: Date.now(), manifest: () => current,
    record: input => session.recordProjectedEvidence(input), harnessDigest: () => digest })).toThrow(/approve this exact agent version/);
  session.close({ reason: "failed" });
  return session.sessionId;
}

const blockPolicy = "schema: amc.a4-update-policy/v2\nchannel: null\nversionPin: null\napprovalRequired: true\nwindows: null\nautoRollbackOn: []\nenforcement: block\n";

it("requests approval of an explicitly selected version", async () => {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const fixture = governanceFixture(), workspace = fixture.workspace;
  const { tokenFile } = loginAs(workspace, "cli-update-owner", ["OWNER"]);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = (...args: string[]) => commands().parseAsync(["lifecycle", ...args], { from: "user" });
  writeFileSync(join(workspace, "block.yaml"), blockPolicy);
  await run("update-policy", "--file", "block.yaml", "--session-token-file", tokenFile);
  expect(output).toHaveBeenLastCalledWith(expect.stringContaining("Installed signed update policy"));
  const first = manifest();
  const firstSession = recordRefusedVersion(workspace, first);
  const current = manifest({ systemPromptSha256: "c".repeat(64) });
  const currentSession = recordRefusedVersion(workspace, current, true);
  await run("update-status");
  expect(output).toHaveBeenLastCalledWith(expect.stringContaining(`Last observed version ${manifestDigest(current)}`));
  await run("update-status", "--request", firstSession, "--session-token-file", tokenFile, "--json");
  const requested = JSON.parse(output.mock.calls.at(-1)?.[0] as string);
  expect(requested).toMatchObject({ versionDigest: manifestDigest(first), sessionId: firstSession, changedParts: null,
    approval: { agentId: first.agentId, requestBindingDigest: expect.any(String) } });
  decideBound(workspace, requested.approval, [OWNER, AUDITOR]);
  await run("update-status", "--request", manifestDigest(current), "--session-token-file", tokenFile, "--json");
  const candidate = JSON.parse(output.mock.calls.at(-1)?.[0] as string);
  expect(candidate).toMatchObject({ versionDigest: manifestDigest(current), sessionId: currentSession,
    lastApprovedVersionDigest: manifestDigest(first), changedParts: ["prompt"], harnessDiff: expect.arrayContaining(["Changed: hooks."]) });
  const signed = getApprovalInboxItem({ workspace, agentId: current.agentId, approvalRequestId: candidate.approval.approvalRequestId });
  expect(signed.requestIntegrity.valid).toBe(true);
  expect(signed.request.authorizationIntent).toMatchObject({ versionDigest: manifestDigest(current), review: {
    sessionId: currentSession, lastApprovedVersionDigest: manifestDigest(first), observedAt: expect.any(Number), changedParts: ["prompt"],
    harnessDiff: expect.arrayContaining(["Changed: hooks."]),
  } });
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await run("update-status", "--request", "absent-session", "--session-token-file", tokenFile);
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("No verified version matches"));
  await run("update-status", "--revoke", "--session-token-file", tokenFile, "--json");
  expect(JSON.parse(output.mock.calls.at(-1)?.[0] as string)).toEqual({ agentId: first.agentId, revoked: true });
  recordRefusedVersion(workspace, first);
  await run("update-policy", "--remove", "--session-token-file", tokenFile);
  expect(output).toHaveBeenLastCalledWith("Removed the signed update policy.");
  await run("update-status", "--json");
  expect(JSON.parse(output.mock.calls.at(-1)?.[0] as string).required).toBe("No update policy is installed.");
});

it("labels update decisions when displaying unverified session history", async () => {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const { workspace } = governanceFixture();
  const { tokenFile } = loginAs(workspace, "cli-update-owner", ["OWNER"]);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  writeFileSync(join(workspace, "block.yaml"), blockPolicy);
  await commands().parseAsync(["lifecycle", "update-policy", "--file", "block.yaml", "--session-token-file", tokenFile], { from: "user" });
  const first = manifest();
  const firstSession = recordRefusedVersion(workspace, first);
  const show = async (...args: string[]) => {
    const cli = new Command().exitOverride();
    registerSessionCommands(cli);
    await cli.parseAsync(["session", "show", firstSession, ...args], { from: "user" });
  };
  await show("--json");
  expect(JSON.parse(output.mock.calls.at(-1)?.[0] as string).updateDecisions).toEqual([
    expect.objectContaining({ verification: "not-checked", versionDigest: manifestDigest(first) }),
  ]);
  await show();
  expect(output).toHaveBeenCalledWith(expect.stringContaining("signature not checked"));
});

it.each(["sqlite", "jsonl"])("verifies a %s session without an update policy with only the original ledger pass", async backend => {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const dir = workspace();
  const session = new SessionService(dir);
  session.open({ agentId: "default", harnessVersion: "1.2.0", compositionDigest: "composition", policyDigest: "none" });
  session.close({ reason: "completed" });
  const fullVerification = vi.spyOn(ledgerVerification, "verifyLedgerIntegrity");
  const scopedVerification = vi.spyOn(updateEvidenceReader, "readVerifiedUpdateSession");
  const log = vi.fn();
  const cli = new Command().exitOverride();
  registerAgentCommands(cli, { log, error: vi.fn(), fail: vi.fn() });
  await cli.parseAsync(["agent-loop", "verify", session.sessionId, "--json", "--allow-unanchored"], { from: "user" });
  expect(fullVerification).toHaveBeenCalledTimes(1);
  expect(scopedVerification).not.toHaveBeenCalled();
  const report = JSON.parse(log.mock.calls.at(-1)?.[0] as string);
  expect(report.integrityOk).toBe(true);
  expect(report).not.toHaveProperty("updateDecisions");
});
