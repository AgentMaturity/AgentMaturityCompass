import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { createLocalVaultPassphrase, localVaultPassphrasePath } from "../../src/vault/localPassphrase.js";
import { monitorPinStatus, pinMonitorKey, canConfirmLocalPin } from "../../src/trust/monitorPin.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

test("account needs an explicit yes from this terminal for a locally generated vault only", async () => {
  const root = mkdtempSync(join(tmpdir(), "account-pin-")), workspace = join(root,"workspace");
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  try {
    clearAgentMarkersForTest();
    vi.stubEnv("AMC_HOME", join(root,"home"));
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root,"checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("CI", undefined);
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    createLocalVaultPassphrase(workspace, "amc-local-");
    initWorkspace({workspacePath:workspace, trustBoundaryMode:"isolated"});
    const terminal = (value: boolean) => Object.defineProperty(process.stdin, "isTTY", { value, configurable:true });
    const yes = vi.fn(async () => "yes");
    terminal(false);
    await expect(pinMonitorKey(workspace,{accountConfirm:yes})).rejects.toThrow();
    terminal(true);
    vi.stubEnv("CODEX_CI","1");
    expect(canConfirmLocalPin(workspace)).toBe(false);
    vi.stubEnv("CODEX_CI",undefined);
    expect(yes).not.toHaveBeenCalled();
    expect(canConfirmLocalPin(workspace)).toBe(true);
    await expect(pinMonitorKey(workspace,{accountConfirm:async () => ""})).rejects.toThrow("declined");
    const before = monitorPinStatus(workspace);
    expect(before.pinned).toBe(false);
    await pinMonitorKey(workspace,{accountConfirm:yes});
    expect(yes).toHaveBeenCalledWith(before.fingerprint);
    expect(monitorPinStatus(workspace).pinned).toBe(true);
    const other = join(root,"own");
    vi.stubEnv("AMC_VAULT_PASSPHRASE",randomUUID());
    initWorkspace({workspacePath:other, trustBoundaryMode:"isolated"});
    writeFileSync(localVaultPassphrasePath(other),process.env.AMC_VAULT_PASSPHRASE!,{mode:0o600});
    expect(canConfirmLocalPin(other)).toBe(false);
  } finally {
    if (tty) Object.defineProperty(process.stdin,"isTTY",tty);
    else delete (process.stdin as {isTTY?:boolean}).isTTY;
    vi.unstubAllEnvs();
  }
}, 180000);
