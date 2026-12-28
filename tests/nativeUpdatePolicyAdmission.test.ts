import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openAgentSession } from "../src/agent/agentSession.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { harnessRowsOf } from "../src/harness/harnessRows.js";
import { runComposedTurn } from "../src/kernel/agentLoopRunner.js";
import { installNativeUpdatePolicy } from "../src/lifecycle/nativeUpdatePolicy.js";
import { describeUpdatePolicyRows, readNativeUpdateObservation, updatePolicyRowsOf, verifiedUpdatePolicyRows } from "../src/lifecycle/updatePolicyEvidence.js";
import { manifestDigest } from "../src/lifecycle/versionManifest.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { loginAs } from "./governor/governanceFixture.js";

const auditType = "AGENT_UPDATE_POLICY_DECISION";
const route = { providerId: "stub", model: "amc-stub-1", params: { max_tokens: 64 } };
let scratch: string;
let workspace: string;
let credentialsHome: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp42-open-")));
  workspace = join(scratch, "workspace");
  credentialsHome = join(scratch, "credentials");
  vi.stubEnv("HOME", scratch);
  vi.stubEnv("AMC_HOME", join(scratch, "amc-home"));
  for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

function run(sessionId: string) {
  return runComposedTurn({ workspace, sessionId, agentId: "default", route, routes: [stubProviderRoute()],
    systemPrompt: "Example persona", prompt: "Say hello", transport: stubProviderTransport(),
    credentials: { homeDir: credentialsHome, env: {}, watch: false, projectDir: null, workspace: null } });
}

function decisions(sessionId: string) {
  return readNativeSessionEvents(workspace, sessionId).filter(row => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === auditType);
}

test("without an update policy ordinary native execution completes and records no update decision", async () => {
  const sessionId = "hp42-no-policy";
  expect((await run(sessionId)).status).toBe("idle");
  const report = await verifyAgentRun(workspace, sessionId);
  expect(report).toMatchObject({ integrityOk: true, requests: [{ status: "reconstructed" }] });
  expect(decisions(sessionId)).toEqual([]);
  expect(readNativeSessionEvents(workspace, sessionId).map(row => row.event_type).filter(type => type.endsWith("/start") || type.endsWith("/end")))
    .toEqual(["turn/start", "step/start", "step/end", "turn/end"]);
});

test("the direct runner refuses an unsigned policy before sending the first request and records the refusal", async () => {
  const sessionId = "hp42-unsigned-cli";
  writeFileSync(join(workspace, ".amc", "update-policy.yaml"), "schema: amc.a4-update-policy/v2\n");
  await expect(run(sessionId)).rejects.toThrow(/update policy/i);
  expect(decisions(sessionId).map(row => JSON.parse(row.meta_json))).toEqual([expect.objectContaining({ decision: "refuse" })]);
  expect(await verifyAgentRun(workspace, sessionId)).toMatchObject({ integrityOk: true, requests: [] });
});

test("the shared session driver refuses an unsigned policy before preparing a request", () => {
  const sessionId = "hp42-unsigned-shared";
  writeFileSync(join(workspace, ".amc", "update-policy.yaml"), "schema: amc.a4-update-policy/v2\n");
  const prepare = vi.fn(() => { throw new Error("The policy should refuse first"); });
  expect(() => openAgentSession({ workspace, sessionId, agentId: "default", route, tools: "none", systemPrompt: "Example persona",
    harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "p".repeat(64), makeLlm: () => ({ prepare }) })).toThrow(/update policy/i);
  expect(prepare).not.toHaveBeenCalled();
  expect(decisions(sessionId).map(row => JSON.parse(row.meta_json))).toEqual([expect.objectContaining({ decision: "refuse" })]);
});

test("notify records one signed exact version that the session display and verified observation can read", async () => {
  const sessionId = "hp42-notify";
  const policy = JSON.stringify({ schema: "amc.a4-update-policy/v2", channel: null, versionPin: null,
    approvalRequired: false, windows: null, autoRollbackOn: [], enforcement: "notify" });
  const { tokenFile } = loginAs(workspace, "native-policy-owner", ["OWNER"]);
  await installNativeUpdatePolicy({ workspace, bytes: Buffer.from(policy), sessionTokenFile: tokenFile });
  expect((await run(sessionId)).status).toBe("idle");
  const rows = await verifiedUpdatePolicyRows(workspace, { sessionId });
  expect(rows).toEqual([expect.objectContaining({ outcome: "notify", decision: "notify", eventId: decisions(sessionId)[0]?.id })]);
  const row = rows[0]!;
  expect(row.versionDigest).toBe(manifestDigest(row.manifest!));
  const harness = harnessRowsOf(readNativeSessionEvents(workspace, sessionId));
  expect(row.harnessDigest).toMatch(/^(?:sha256:)?[a-f0-9]{64}$/);
  expect(row.harnessDigest).toBe(harness[0]?.harnessDigest);
  expect(describeUpdatePolicyRows(rows)).toEqual([expect.stringContaining(`notify reported an unapproved version · ${row.versionDigest}`)]);
  expect(await readNativeUpdateObservation(workspace, "default")).toEqual({ manifest: row.manifest, ts: row.ts });
  const forged = { ...decisions(sessionId)[0]!, meta_json: JSON.stringify({ ...row, versionDigest: `sha256:${"0".repeat(64)}` }) };
  expect(updatePolicyRowsOf([forged])).toEqual([]);
});

test("ACP passes the update-policy refusal and its reason to the SDK and Studio", async () => {
  const { prepareAcpNativeSession } = await import("../src/acp/acpNativeSession.js");
  const sessionId = "hp42-unsigned-acp";
  writeFileSync(join(workspace, ".amc", "update-policy.yaml"), "schema: amc.a4-update-policy/v2\n");
  const prepare = vi.fn(() => { throw new Error("The policy should refuse first"); });
  await expect(prepareAcpNativeSession({ session: { workspace, sessionId, agentId: "default", route, tools: "none", systemPrompt: "Example persona",
    harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "p".repeat(64), makeLlm: () => ({ prepare }) },
    signal: new AbortController().signal, initiator: "test-owner", onApprovalRaised: () => undefined }))
    .rejects.toMatchObject({ acpCode: -32003, acpData: { reason: "update-policy-refused" },
      message: expect.stringContaining("The update policy signature is missing.") });
  expect(prepare).not.toHaveBeenCalled();
});
