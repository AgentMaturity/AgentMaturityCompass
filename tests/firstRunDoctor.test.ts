import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDoctorRules } from "../src/doctor/doctorRules.js";
import { renderDoctorText } from "../src/doctor/doctorReport.js";
import { doctorNextSteps, firstRunActions, firstRunFixCommands, PINNED_VERIFY_COMMAND, STUB_FIRST_TURN_COMMAND } from "../src/doctor/firstRunPlan.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";

/**
 * First-run diagnostic (brief §7 item 4, §7a): `amc doctor` must name each
 * missing precondition for a governed turn AND the exact command that fixes
 * it. A refusal that does not name its fix is a defect.
 *
 * The two preconditions a fresh `amc init` leaves open are the runtime
 * firewall policy (every tool call is denied with `missing-policy` until it
 * is signed) and a vault passphrase in the shell (every signing command
 * refuses with "Vault locked" without one). Everything else the doctor
 * touches is seamed off here; passing this file qualifies the diagnostic's
 * wording and status, not a notary, gateway, adapter or signature.
 */
const seam = vi.hoisted(() => ({
  signature: { valid: true, signatureExists: true, reason: null as string | null },
  firewall: {
    integrity: "uninitialized" as "uninitialized" | "invalid" | "trusted",
    policy: null as null | { enabled: boolean; mode: "observe" | "warn" | "block"; failClosedOnMissingPolicy: boolean },
    revision: null as number | null,
    reason: "No Runtime Firewall policy has been initialized."
  },
  vaultUnlocked: false,
  rememberedAt: null as string | null
}));
vi.mock("../src/studio/studioSupervisor.js", () => ({ studioStatus: () => ({ running: false, state: null }) }));
vi.mock("../src/vault/vaultCli.js", () => ({ vaultStatusNow: () => ({ unlocked: seam.vaultUnlocked }) }));
vi.mock("../src/vault/passphraseStore.js", () => ({ rememberedStores: () => "the macOS Keychain (service amc-vault) or /fixture/amc-home/vault-credentials.json",
  rememberedUnlockLocation: () => seam.rememberedAt }));
vi.mock("../src/governor/actionPolicyEngine.js", () => ({ verifyActionPolicySignature: () => seam.signature }));
vi.mock("../src/toolhub/toolhubCli.js", () => ({ verifyToolhubConfig: () => seam.signature }));
vi.mock("../src/budgets/budgets.js", () => ({ verifyBudgetsConfigSignature: () => seam.signature }));
vi.mock("../src/approvals/approvalPolicyEngine.js", () => ({ verifyApprovalPolicySignature: () => seam.signature }));
vi.mock("../src/adapters/adapterConfigStore.js", () => ({ verifyAdaptersConfigSignature: () => seam.signature }));
vi.mock("../src/gateway/config.js", () => ({ loadGatewayConfig: () => ({}), routeBaseUrls: () => [{ prefix: "/openai" }] }));
vi.mock("../src/leases/leaseCli.js", () => ({ issueLeaseForCli: () => ({ token: "never-used" }) }));
vi.mock("../src/workspaces/workspaceId.js", () => ({ workspaceIdFromDirectory: () => "fixture-workspace" }));
vi.mock("../src/adapters/adapterCli.js", () => ({ adaptersDetectCli: () => [] }));
// Hook installations are read by hookReleaseCheck (its own test: tests/hookReleaseQualification.test.ts); this seam has none.
vi.mock("../src/watch/hookReleaseCheck.js", () => ({ hookReleaseDoctorChecks: () => [] }));
vi.mock("../src/toolhub/toolhubValidators.js", () => ({ pathAllowedByPatterns: () => ({ ok: false }) }));
vi.mock("../src/trust/trustConfig.js", () => ({ checkNotaryTrust: async () => ({ ok: true, reasons: [] }), loadTrustConfig: () => ({ trust: { mode: "LOCAL_VAULT" } }), verifyTrustConfigSignature: () => seam.signature }));
vi.mock("../src/crypto/signing/signer.js", () => ({ signDigestWithPolicyAsync: async () => undefined }));
vi.mock("../src/crypto/keys.js", () => ({ verifyKeyHistoryChain: () => ({ ok: true }) }));
vi.mock("../src/doctor/nativeModuleProbe.js", () => ({ nativeModuleCheck: () => ({ id: "native-modules", status: "PASS", message: "seam" }) }));
vi.mock("../src/runtime/firewall.js", () => ({
  inspectRuntimeFirewallPolicy: () => ({
    integrity: seam.firewall.integrity,
    policy: seam.firewall.policy,
    revision: seam.firewall.revision,
    reason: seam.firewall.reason,
    path: "/fixture/.amc/firewall/policy.json",
    signaturePath: "/fixture/.amc/firewall/policy.json.sig",
    journalPath: null,
    checkpointPath: null
  })
}));

const PASSPHRASE_ENV = "AMC_VAULT_PASSPHRASE";

describe("amc doctor names each first-run precondition and its fix", () => {
  let root: string;
  let priorPassphrase: string | undefined;
  beforeEach(() => {
    priorPassphrase = process.env[PASSPHRASE_ENV];
    delete process.env[PASSPHRASE_ENV];
    seam.signature = { valid: true, signatureExists: true, reason: null };
    seam.firewall = { integrity: "uninitialized", policy: null, revision: null, reason: "No Runtime Firewall policy has been initialized." };
    seam.vaultUnlocked = false;
    seam.rememberedAt = null;
    root = mkdtempSync(join(tmpdir(), "amc-first-run-doctor-"));
    mkdirSync(join(root, ".amc"));
    writeFileSync(join(root, ".amc", "amc.config.yaml"), "{}\n");
    writeFileSync(join(root, ".amc", "gateway.yaml"), "{}\n");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
    if (priorPassphrase === undefined) delete process.env[PASSPHRASE_ENV];
    else process.env[PASSPHRASE_ENV] = priorPassphrase;
  });

  it("warns on a workspace with no signed firewall policy and names `amc firewall enable`", async () => {
    // Plain `amc doctor` is the first-run diagnostic: it must name the
    // precondition and its fix. It keeps the exit code for broken artifacts
    // (tests/adaptersDoctorLeaseCarriers treats a fresh init as `ok`).
    const report = await runDoctorRules(root);
    const check = report.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(check, "the firewall precondition must be a named check").toBeDefined();
    expect(check?.status).toBe("WARN");
    expect(check?.message).toMatch(/every tool call is denied/i);
    expect(check?.message).toContain("missing-policy");
    expect(check?.fixHint).toBe("Run: amc firewall enable");
    expect(report.ok).toBe(true);
    const text = renderDoctorText(report);
    expect(text).toContain("[WARN] runtime-firewall-policy");
    expect(text).toContain("fix: Run: amc firewall enable");
    expect(text).toMatch(/Warnings with a fix: \d+/);
    expect(text).not.toContain("All critical checks pass");
  });

  it("fails closed under --strict when no signed firewall policy exists", async () => {
    const report = await runDoctorRules(root, { strict: true });
    const check = report.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(check?.status).toBe("FAIL");
    expect(check?.fixHint).toBe("Run: amc firewall enable");
    expect(report.ok).toBe(false);
    expect(renderDoctorText(report)).toContain("[FAIL] runtime-firewall-policy");
  });

  it("fails an invalid firewall policy and names the inspection and migration commands", async () => {
    seam.firewall = { integrity: "invalid", policy: null, revision: null, reason: "Runtime Firewall policy is uncheckpointed or invalid: signature mismatch." };
    const report = await runDoctorRules(root);
    const check = report.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(check?.status).toBe("FAIL");
    expect(check?.message).toContain("signature mismatch");
    expect(check?.fixHint).toContain("amc firewall status");
    expect(check?.fixHint).toContain("amc firewall migrate-signature --approve-legacy-kind");
  });

  it("warns on a signed but disabled policy and names the command that enables it", async () => {
    seam.firewall = { integrity: "trusted", policy: { enabled: false, mode: "observe", failClosedOnMissingPolicy: false }, revision: 2, reason: "ok" };
    const report = await runDoctorRules(root);
    const check = report.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(check?.status).toBe("WARN");
    expect(check?.message).toContain("revision 2");
    expect(check?.fixHint).toBe("Run: amc firewall enable");
  });

  it("passes a signed, enabled policy and reports its mode and revision", async () => {
    seam.firewall = { integrity: "trusted", policy: { enabled: true, mode: "warn", failClosedOnMissingPolicy: true }, revision: 1, reason: "ok" };
    process.env[PASSPHRASE_ENV] = "fixture-passphrase";
    const report = await runDoctorRules(root);
    const check = report.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(check).toMatchObject({ status: "PASS" });
    expect(check?.message).toContain("warn");
    expect(check?.message).toContain("revision 1");
    expect(check?.fixHint).toBeUndefined();
    expect(report.ok).toBe(true);
  });

  it("names the passphrase export when no vault passphrase is in the shell", async () => {
    const report = await runDoctorRules(root);
    const vault = report.checks.find((row) => row.id === "vault");
    expect(vault?.status).toBe("WARN");
    expect(vault?.message).toContain("Vault locked");
    expect(vault?.message).toContain("amc firewall enable");
    expect(vault?.fixHint).toContain("export AMC_VAULT_PASSPHRASE=");
    // CLI-02: `amc vault unlock` lasts only for its own command, so it is not offered as the fix.
    expect(vault?.fixHint).toContain("amc vault unlock lasts only for its own command");
    expect(vault?.fixHint).not.toContain("interactive alternative: amc vault unlock");
    // B2: a newcomer whose passphrase `amc up` generated never saw it; the advice names where it is kept.
    expect(vault?.fixHint).toContain("remembered is kept in the macOS Keychain (service amc-vault) or /fixture/amc-home/vault-credentials.json");
  });

  it("says why a remembered passphrase is not used in this shell (LIVE-VAULT-01)", async () => {
    for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined);
    vi.stubEnv("CLAUDECODE", "1");
    const vault = (await runDoctorRules(root)).checks.find((row) => row.id === "vault");
    expect(vault?.status).toBe("WARN");
    expect(vault?.fixHint).toContain("remembered is kept in the macOS Keychain (service amc-vault) or /fixture/amc-home/vault-credentials.json; "
      + "it is not used here because this shell carries the agent marker CLAUDECODE");
  });

  it("asks for nothing at a person's terminal, where each command that signs asks for the keys", async () => {
    for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined);
    const tty = process.stdin.isTTY;
    process.stdin.isTTY = true;
    try {
      const report = await runDoctorRules(root);
      expect(report.checks.find((row) => row.id === "vault")).toEqual({ id: "vault", status: "INFO",
        message: "The keys of this folder are locked. A command that signs asks for them at this terminal." });
      expect(renderDoctorText(report)).not.toMatch(/AMC is locked|Vault locked/);
    } finally { process.stdin.isTTY = tty; }
  });

  it("passes the vault check when a remembered passphrase unlocked it, naming where it was kept", async () => {
    seam.vaultUnlocked = true;
    seam.rememberedAt = "/fixture/amc-home/vault-credentials.json";
    const vault = (await runDoctorRules(root)).checks.find((row) => row.id === "vault");
    expect(vault?.status).toBe("PASS");
    expect(vault?.message).toContain("remembered in /fixture/amc-home/vault-credentials.json");
  });

  it("fails when the AMC home is open to group or other, as Studio would refuse to start", async () => {
    const home = join(root, "amc-home");
    mkdirSync(home, { mode: 0o755 });
    chmodSync(home, 0o755);
    vi.stubEnv("AMC_HOME", home);
    try {
      const report = await runDoctorRules(root);
      const check = report.checks.find((row) => row.id === "amc-home-permissions");
      if (process.platform === "win32") { expect(check?.status).toBe("INFO"); return; }
      expect(check?.status).toBe("FAIL");
      expect(check?.fixHint).toBe(`Run: chmod 700 ${home}`);
      expect(report.ok).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it("passes the vault check when AMC_VAULT_PASSPHRASE is set, without echoing it", async () => {
    process.env[PASSPHRASE_ENV] = "fixture-passphrase-do-not-print";
    const report = await runDoctorRules(root);
    const vault = report.checks.find((row) => row.id === "vault");
    expect(vault?.status).toBe("PASS");
    expect(vault?.message).toContain("AMC_VAULT_PASSPHRASE");
    expect(renderDoctorText(report)).not.toContain("fixture-passphrase-do-not-print");
  });

  it("derives the ordered fix commands from the report so the CLI can print them verbatim", async () => {
    const report = await runDoctorRules(root, { strict: true });
    const fixes = firstRunFixCommands(report);
    const commands = fixes.map((fix) => fix.cmd);
    expect(commands).toContain("amc firewall enable");
    expect(commands.some((cmd) => cmd.startsWith("export AMC_VAULT_PASSPHRASE="))).toBe(true);
    // Only checks that still need attention are fix steps; a PASS never is.
    const passIds = new Set(report.checks.filter((row) => row.status === "PASS").map((row) => row.id));
    for (const fix of fixes) expect(passIds.has(fix.checkId)).toBe(false);
    // The blocking fix comes first: a FAIL outranks a WARN.
    const firstFail = fixes.findIndex((fix) => fix.status === "FAIL");
    const firstWarn = fixes.findIndex((fix) => fix.status === "WARN");
    // Under --strict the missing firewall policy is the FAIL, and it sorts first.
    expect(firstFail).toBe(0);
    expect(fixes[0]!.checkId).toBe("runtime-firewall-policy");
    expect(firstWarn === -1 || firstFail < firstWarn).toBe(true);
  });

  it("lists optional adapter installs after the closing steps, so the first score is not ranked below them", () => {
    const steps = doctorNextSteps({ ok: true, mode: "WORKSPACE", workspaceInitialized: true, strict: false, checks: [
      { id: "adapter-openhands-cli", status: "WARN", message: "openhands-cli: missing commands: openhands", fixHint: "Install/enable openhands-cli CLI or use generic-cli" },
      { id: "runtime-firewall-policy", status: "WARN", message: "Runtime Firewall policy missing", fixHint: "Run: amc firewall enable" },
      { id: "sig-tools", status: "FAIL", message: "tools.yaml signature invalid", fixHint: "Run: amc fix-signatures" },
      { id: "node-version", status: "PASS", message: "Node 22" }
    ] }, [{ cmd: "amc", desc: "Get your first full maturity score" }]);
    expect(steps.map((step) => step.cmd)).toEqual(["amc fix-signatures", "amc firewall enable", "amc", "Install/enable openhands-cli CLI or use generic-cli"]);
    expect(steps[0]?.desc).toBe("[FAIL] sig-tools: tools.yaml signature invalid");
  });
});

describe("the first-run action plan `amc init` prints", () => {
  it("names the chat with tools in a new workspace, where they are on, and the firewall policy only where they are off", () => {
    const on = firstRunActions(true), off = firstRunActions();
    expect(on.map((action) => action.cmd)).toEqual(["amc", "amc agent-loop chat --provider stub", "amc agent-loop chat", PINNED_VERIFY_COMMAND]);
    expect(on[2]?.desc).toBe("Chat with an AI you have a key for, or one on this computer. It may read the files in this folder. It asks you before it changes one.");
    expect(on.filter((_, index) => index !== 2)).toEqual(off.filter((_, index) => index !== 2));
  });

  it("starts plain (the menu, a keyless demo chat, the firewall policy) and ends with the optional monitor-key pin", () => {
    const actions = firstRunActions();
    expect(actions.map((action) => action.cmd)).toEqual(["amc", "amc agent-loop chat --provider stub", "amc firewall enable", PINNED_VERIFY_COMMAND]);
    // Without a pinned monitor key the verdict is UNANCHORED (exit 1), so the plan still names the pin, as an optional last step.
    expect(PINNED_VERIFY_COMMAND).toBe("amc agent-loop verify <session-id> --expect-monitor <monitor sha256>");
    expect(actions[3]?.desc).toContain(".amc/keys/monitor_ed25519.pub");
    expect(actions[3]?.desc).toMatch(/^Optional/);
    // The keyless turn (the demo chat and the scripted form doctor keeps) is the stub provider with no credential reference.
    expect(actions[1]?.cmd).toContain("--provider stub");
    expect(STUB_FIRST_TURN_COMMAND).toContain("--provider stub");
    expect(STUB_FIRST_TURN_COMMAND).toContain("--model amc-stub-1");
    expect(STUB_FIRST_TURN_COMMAND).not.toContain("--credential");
    for (const action of actions) expect(action.desc.length).toBeGreaterThan(20);
  });
});
