import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, expect, test, vi } from "vitest";
import { replayNativeSession } from "../src/agent/nativeRecordedReplay.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import * as workspaceHarness from "../src/harness/harnessWorkspace.js";
import { rotateDataKey } from "../src/ledger/encryption/dataKeys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { LOOP_MODEL, LOOP_PROVIDER, loopHarness, textStep } from "./helpers/agentLoopHarness.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function admittedSource(archivedModel = LOOP_MODEL, secondTurn = false) {
  const run = loopHarness({ scripts: [textStep("recorded reply")] });
  dirs.push(run.dir);
  recordHarnessRecord(run.session, { route: { providerId: LOOP_PROVIDER, model: archivedModel, params: { max_tokens: 256 } }, sources: [] });
  run.driver.followup("recorded input");
  await run.driver.whenIdle();
  if (secondTurn) {
    run.driver.followup("second recorded input");
    await run.driver.whenIdle();
  }
  run.finish();
  const replayWorkspace = mkdtempSync(join(tmpdir(), "amc-replay-admission-"));
  dirs.push(replayWorkspace);
  initWorkspace({ workspacePath: replayWorkspace, agentId: "default" });
  return { workspace: run.dir, replayWorkspace, sessionId: run.sessionId,
    expectedMonitorFingerprint: sha256Hex(getPublicKeyPem(run.dir, "monitor")) };
}

function configureEncryption(workspace: string, ledgerEncryptionEnabled: boolean, blobEncryptionEnabled: boolean): void {
  const policy = loadOpsPolicy(workspace);
  Object.assign(policy.opsPolicy.encryption, { ledgerEncryptionEnabled, blobEncryptionEnabled });
  writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
  signOpsPolicy(workspace);
}

test("refuses an encrypted source ledger policy before writing into a plaintext replay workspace", async () => {
  const options = await admittedSource();
  configureEncryption(options.workspace, true, true);
  await expect(replayNativeSession(options)).rejects.toThrow(/initiali[sz]e.*encryption/i);
  const ledger = openLedger(options.replayWorkspace, { readonly: true });
  try { expect(ledger.getAllSessions().some(row => row.binary_path === "recorded-replay")).toBe(false); }
  finally { ledger.close(); }
});

test("requires the blob path also to be encrypted when replaying an encrypted source ledger", async () => {
  const options = await admittedSource();
  configureEncryption(options.workspace, true, false);
  configureEncryption(options.replayWorkspace, true, false);
  await expect(replayNativeSession(options)).rejects.toThrow(/initiali[sz]e.*encryption/i);

  configureEncryption(options.replayWorkspace, true, true);
  await rotateDataKey(options.replayWorkspace);
  const replay = await replayNativeSession(options);
  expect(replay.result).toBe("reproduced");
  const ledger = openLedger(options.replayWorkspace, { readonly: true });
  try {
    const payloads = ledger.getAllEvents().filter(row => row.session_id === replay.sessionId && row.payload_path !== null);
    expect(payloads.map(row => row.event_type)).toContain("user/message");
    expect(payloads.every(row => row.payload_path?.endsWith(".blob"))).toBe(true);
  } finally { ledger.close(); }
});

test("omits structural harness differences from a clean offline replay", async () => {
  const options = await admittedSource();
  const replay = await replayNativeSession(options);
  expect(replay.result).toBe("reproduced");
  expect(replay.sourceHarness).toMatch(/^[0-9a-f]{64}$/);
  expect(replay.replayHarness).toMatch(/^[0-9a-f]{64}$/);
  expect(replay.replayHarness).not.toBe(replay.sourceHarness);
  expect(replay.harnessDifferences).toEqual([]);
  expect(replay.sourceAuthority).toEqual({ fingerprint: options.expectedMonitorFingerprint, kind: "explicit-pin", trustListId: null });
});

// HP-43: a recorded route this build cannot reproduce is refused by name, never run under another composition.
test("refuses with composition-differs when the archived route metadata differs from the replay input", async () => {
  const replay = await replayNativeSession(await admittedSource("different-archived-model"));
  expect(replay).toMatchObject({ result: "cannot replay", reason: "composition-differs", requests: 0, calls: 0 });
  expect(replay.harnessDifferences).toEqual(["model", "providerParams"]);
});

test("captures the current source harness once for all recorded steps", async () => {
  const options = await admittedSource(LOOP_MODEL, true);
  const read = vi.spyOn(workspaceHarness, "readWorkspaceHarness");
  const replay = await replayNativeSession(options);
  expect(replay).toMatchObject({ result: "reproduced", requests: 2 });
  expect(read.mock.calls.filter(([path]) => path === realpathSync(options.workspace)).map(([, agentId]) => agentId)).toEqual(["default"]);
});
