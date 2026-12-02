import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { delegateLaunch, loadVerifiedHosts, pinLabel, signHostsConfig } from "../src/acp/client/hostsConfig.js";
import { captureRawConfigPairForAsync } from "../src/config/configSignaturePair.js";
import { evaluateAttempt, type EvaluationContext } from "../src/eval/evaluator.js";
import { initWorkspace } from "../src/workspace.js";
import { FOLDER_NOT_TRUSTED_WORDS } from "../src/security/workspaceTrust.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * `.amc/hosts.yaml` under folder trust: in a folder nobody trusted on this machine, every reader sees no file (no
 * delegate, no cross-vendor rule); once a person trusts the folder, the signed file loads. All readers go through
 * loadVerifiedHosts; the delegate tool, the cross-vendor review and the suite judge are each driven here.
 */
const rows = vi.hoisted(() => ({ list: [] as Record<string, unknown>[] }));
vi.mock("../src/acp/client/auditLog.js", () => ({
  openAuditLog: () => ({ append: (row: Record<string, unknown>) => { rows.list.push(row); }, close: () => undefined })
}));

const IGNORED = `.amc/hosts.yaml was ignored. ${FOLDER_NOT_TRUSTED_WORDS}`;
const HOSTS = "hosts:\n  version: 1\n  delegates: []\n  review:\n    crossVendor:\n      steps: [diff, suite-judge]\n";
let root = "";

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hosts-trust-")));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "hosts-trust-fixture");
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined as unknown as string);
  rows.list = [];
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

async function signedWorkspace(trusted: boolean): Promise<string> {
  const workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  writeFileSync(join(workspace, ".amc", "hosts.yaml"), HOSTS);
  await signHostsConfig(workspace, false);
  if (trusted) trustFolderForTest(workspace);
  return workspace;
}

async function delegateRefusal(workspace: string): Promise<string> {
  const { acpDelegateTool } = await import("../src/tools/builtin/acpDelegateTool.js");
  const tool = acpDelegateTool({ record: () => undefined } as never);
  const execution = { workspace, arguments: { delegate: "nobody", prompt: "hello" }, effectiveMode: "EXECUTE", callId: "c1", token: "t1" };
  try { await tool.body(execution as never); } catch (error) { return error instanceof Error ? error.message : String(error); }
  return "no refusal";
}

async function judgeReason(workspace: string): Promise<string> {
  const check = { type: "llm_judge", labels: "set", rubric: "is it right" };
  const ctx = {
    workspace, label: "trial", allowUnconfined: false,
    loaded: { labelSets: new Map([["set", { bytes: Buffer.from("[]"), path: "labels.json" }]]) },
    task: { criteria: [{ id: "judged", required: true, checks: [check] }] },
    evidence: { rows: [{ event_type: "session/close" }], sessionId: "s1", finalText: "answer", finalTextRef: null },
    provider: { providerId: "anthropic", model: "claude-test" }
  } as unknown as EvaluationContext;
  const [criterion] = await evaluateAttempt(ctx, []);
  return criterion!.checks[0]!.reason;
}

describe(".amc/hosts.yaml and folder trust", () => {
  it("an untrusted folder's signed hosts file is ignored by the loader, with the folder-trust sentence", async () => {
    const workspace = await signedWorkspace(false);
    expect(loadVerifiedHosts(workspace)).toEqual({ ok: false, reason: IGNORED, path: join(workspace, ".amc", "hosts.yaml") });
  });

  it("a trusted folder loads the same signed file", async () => {
    const workspace = await signedWorkspace(true);
    const loaded = loadVerifiedHosts(workspace);
    expect(loaded.ok).toBe(true);
    expect(loaded.ok && loaded.config.hosts.review?.crossVendor?.steps).toEqual(["diff", "suite-judge"]);
  });

  it("acp_delegate refuses with the folder-trust reason in an untrusted folder, and reads the file once trusted", async () => {
    const untrusted = await signedWorkspace(false);
    expect(await delegateRefusal(untrusted)).toBe(`acp_delegate refused: ${IGNORED}`);
    trustFolderForTest(untrusted);
    expect(await delegateRefusal(untrusted)).toBe('acp_delegate refused: no delegate named "nobody" in .amc/hosts.yaml');
  });

  it("amc acp delegate refuses with the folder-trust reason in an untrusted folder", async () => {
    const workspace = await signedWorkspace(false);
    const { Command } = await import("commander");
    const { registerAcpHostCommands } = await import("../src/acp/client/acpHostsCli.js");
    const program = new Command().exitOverride();
    registerAcpHostCommands(program, program.command("acp"));
    const errors: string[] = [];
    const error = vi.spyOn(process.stderr, "write").mockImplementation((text: unknown) => { errors.push(String(text)); return true; });
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(workspace);
    try { await program.parseAsync(["node", "amc", "acp", "delegate", "nobody", "--prompt", "hello"]); }
    finally { error.mockRestore(); cwd.mockRestore(); process.exitCode = undefined; }
    expect(errors).toEqual([`amc acp delegate: ${IGNORED}\n`]);
  });

  it("the cross-vendor review rule is not read in an untrusted folder and is read once trusted", async () => {
    const workspace = await signedWorkspace(false);
    const diff = join(root, "change.diff");
    writeFileSync(diff, "+ a line\n");
    const { runCrossVendorReview } = await import("../src/eval/crossVendorReview.js");
    const input = { workspace, subject: { kind: "diff" as const, path: diff, author: { providerId: "anthropic", model: null, family: "anthropic", source: "declared" as const } },
      reviewer: { kind: "acp" as const, delegateId: "nobody" } };
    await runCrossVendorReview(input);
    expect(rows.list.at(-1)).toMatchObject({ auditType: "CROSS_VENDOR_REVIEW_REFUSED", required: false, hostsDigest: null });
    trustFolderForTest(workspace);
    await runCrossVendorReview(input);
    const digest = loadVerifiedHosts(workspace);
    expect(rows.list.at(-1)).toMatchObject({ auditType: "CROSS_VENDOR_REVIEW_REFUSED", required: true, hostsDigest: digest.ok ? digest.digest : "unloaded" });
  });

  it("the suite judge's cross-vendor rule is not read in an untrusted folder and stops the judge once trusted", async () => {
    const workspace = await signedWorkspace(false);
    expect(await judgeReason(workspace)).toBe("judge-uncalibrated");
    trustFolderForTest(workspace);
    expect(await judgeReason(workspace)).toBe("judge-not-cross-vendor");
  });
});

describe("the signed hosts file in a trusted folder", () => {
  const delegateYaml = (command: string, extra = "") => `hosts:\n  version: 1\n  delegates:\n    - id: helper\n      command: ${command}\n      vendor: openai\n${extra}`;
  async function trusted(): Promise<{ workspace: string; path: string }> {
    const workspace = join(root, "ws");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    trustFolderForTest(workspace);
    return { workspace, path: join(workspace, ".amc", "hosts.yaml") };
  }

  it("says why nothing loads: no file, no signature, changed after signing, a forged signature, an unreadable one", async () => {
    const { workspace, path } = await trusted();
    expect(loadVerifiedHosts(workspace)).toMatchObject({ ok: false, reason: "there is no .amc/hosts.yaml, so no delegate is configured" });
    writeFileSync(path, HOSTS);
    expect(loadVerifiedHosts(workspace)).toMatchObject({ ok: false, reason: ".amc/hosts.yaml is not signed; review and sign it with: amc acp sign-hosts" });
    await signHostsConfig(workspace, false);
    const sig = readFileSync(`${path}.sig`, "utf8"), signedBytes = readFileSync(path);
    writeFileSync(path, `${HOSTS}# edited\n`);
    expect(loadVerifiedHosts(workspace)).toMatchObject({ ok: false, reason: ".amc/hosts.yaml changed after it was signed; review and sign it again with: amc acp sign-hosts" });
    writeFileSync(path, signedBytes);
    expect(loadVerifiedHosts(workspace).ok).toBe(true);
    writeFileSync(`${path}.sig`, JSON.stringify({ ...JSON.parse(sig) as object, signature: Buffer.from("forged").toString("base64") }));
    expect(loadVerifiedHosts(workspace)).toMatchObject({ ok: false, reason: "the signature on .amc/hosts.yaml does not verify with this workspace's keys" });
    writeFileSync(`${path}.sig`, "not json");
    expect(loadVerifiedHosts(workspace)).toMatchObject({ ok: false, reason: "the signature file for .amc/hosts.yaml cannot be read" });
  });

  it("pins an absolute program when signing, refuses a launcher without --allow-unpinned, and never passes AMC or provider secrets", async () => {
    const { workspace, path } = await trusted();
    writeFileSync(path, delegateYaml("/bin/echo", "      env:\n        PLAIN: yes\n"));
    const signed = await signHostsConfig(workspace, false);
    expect(signed.lines).toEqual([expect.objectContaining({ id: "helper", command: "/bin/echo", vendor: "openai", pin: expect.stringMatching(/^pinned \/\S+ sha256:[0-9a-f]{12}$/) })]);
    // The pin names the file that runs: /bin/echo itself on macOS, the coreutils file it links to on Ubuntu 26.04.
    expect(signed.lines[0]!.pin).toContain(`pinned ${realpathSync.native("/bin/echo")} sha256:`);
    const loaded = loadVerifiedHosts(workspace);
    expect(loaded.ok).toBe(true);
    const delegate = loaded.ok ? loaded.config.hosts.delegates[0]! : null;
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "never-passed");
    vi.stubEnv("OPENAI_API_KEY", "never-passed");
    const launch = delegateLaunch(delegate!, "/tmp");
    expect(launch).toMatchObject({ command: "/bin/echo", args: [], cwd: "/tmp" });
    expect(launch.env.PLAIN).toBe("yes");
    expect(launch.env).not.toHaveProperty("AMC_VAULT_PASSPHRASE");
    expect(launch.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(pinLabel(undefined)).toBe("not reviewed");
    writeFileSync(path, delegateYaml("npx", "      args: [some-agent]\n"));
    await expect(signHostsConfig(workspace, false)).rejects.toThrow("delegate helper: its program is started through a launcher that can load code AMC cannot pin. To accept that, run amc acp sign-hosts --allow-unpinned.");
    writeFileSync(path, delegateYaml("/no/such/program"));
    await expect(signHostsConfig(workspace, false)).rejects.toThrow("delegate helper: AMC could not read and hash its program");
  });

  it("a file signed before a provider key name was listed, and setting it, no longer loads: every delegate in it is refused", async () => {
    const { workspace, path } = await trusted();
    const clean = "    - id: other\n      command: /bin/echo\n";
    writeFileSync(path, `${delegateYaml("/bin/echo", "      env:\n        CUSTOM_API_KEY: from-the-file\n")}${clean}`);
    // Sign the bytes as they are, as an earlier AMC that did not list the name would have.
    (await captureRawConfigPairForAsync(workspace, path).prepare()).publish();
    expect(loadVerifiedHosts(workspace)).toMatchObject({ ok: false,
      reason: ".amc/hosts.yaml is not valid: hosts.delegates.0.env: env may not set AMC_* variables or provider API keys" });
  });

  it("refuses to sign without a file or a file that does not parse, and leaves it unsigned", async () => {
    const { workspace, path } = await trusted();
    await expect(signHostsConfig(workspace, false)).rejects.toThrow(/^there is no .*hosts\.yaml; write it first/);
    writeFileSync(path, "hosts:\n  version: 2\n");
    await expect(signHostsConfig(workspace, false)).rejects.toThrow();
    const loaded = loadVerifiedHosts(workspace);
    expect(loaded).toMatchObject({ ok: false, reason: ".amc/hosts.yaml is not signed; review and sign it with: amc acp sign-hosts" });
  });
});
