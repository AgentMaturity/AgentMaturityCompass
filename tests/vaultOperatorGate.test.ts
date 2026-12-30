import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prompt = vi.hoisted(() => vi.fn());
/** The streams each prompt module was created with (the governance question must go to stderr). */
const promptModules = vi.hoisted(() => [] as unknown[]);
vi.mock("inquirer", () => ({ default: { prompt, createPromptModule: (options: unknown) => { promptModules.push(options); return prompt; } } }));

import { setMode } from "../src/mode/mode.js";
import { initWorkspace } from "../src/workspace.js";
import { lockVault, vaultStatus } from "../src/vault/vault.js";
import { keysetAnchoring } from "../src/keys/keyset.js";
import { AGENT_ENV_MARKERS, askToUnlockForSigning, confirmRememberedUnlock, GOVERNANCE_SIGNING_PATHS, interactiveOperator, isGovernancePath } from "../src/vault/operatorContext.js";
import { rememberedUnlockLocation, rememberVaultPassphrase, unlockWithRememberedPassphrase } from "../src/vault/passphraseStore.js";
import { unlockVaultInteractive } from "../src/vault/vaultCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { putFiles, standInCodex } from "./helpers/otherPrograms.js";

/**
 * LIVE-VAULT-01 (S3): the passphrase `amc up` remembered unlocks the vault only for an interactive operator (stdin a
 * terminal, no agent mode, no agent marker), and a governance command opened from it asks first. The vitest worker
 * inherits CLAUDECODE from a Claude Code shell, so every case starts with the markers cleared.
 */
const PASS = "operator-gate-pass-123";
const roots: string[] = [];
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

function setTTY(stream: NodeJS.ReadStream | NodeJS.WriteStream, value: boolean | undefined): void {
  Object.defineProperty(stream, "isTTY", { value, configurable: true, writable: true });
}

function restoreTTY(stream: NodeJS.ReadStream | NodeJS.WriteStream, original: PropertyDescriptor | undefined): void {
  if (original) Object.defineProperty(stream, "isTTY", original);
  else delete (stream as { isTTY?: boolean }).isTTY;
}

function tempDir(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function rememberedWorkspace(): { workspace: string; env: NodeJS.ProcessEnv; file: string } {
  const root = realpathSync(tempDir("amc-operator-gate-")); // a command started in it reads the real path, and on a Mac the temporary folder is a link
  const workspace = join(root, "ws");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const file = join(root, "vault-credentials.json");
  const env = { AMC_VAULT_REMEMBER_FILE: file } as NodeJS.ProcessEnv;
  rememberVaultPassphrase(workspace, PASS, env);
  return { workspace, env, file };
}

/** The declined flag is process-level by design, so a case that sets it gets its own module instances. */
async function freshModules() {
  vi.resetModules();
  return {
    ...(await import("../src/vault/operatorContext.js")),
    ...(await import("../src/vault/passphraseStore.js")),
    vaultStatus: (await import("../src/vault/vault.js")).vaultStatus
  };
}

beforeEach(() => {
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined);
  prompt.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  restoreTTY(process.stdin, stdinTTY);
  restoreTTY(process.stdout, stdoutTTY);
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("the remembered passphrase unlocks for an interactive operator only", () => {
  it("leaves the vault locked without a terminal on stdin, and unlocks with one", () => {
    const { workspace, env, file } = rememberedWorkspace();
    setTTY(process.stdin, false);
    unlockWithRememberedPassphrase(workspace, env);
    expect(vaultStatus(workspace).unlocked).toBe(false);
    setTTY(process.stdin, true);
    unlockWithRememberedPassphrase(workspace, env);
    expect(vaultStatus(workspace).unlocked).toBe(true);
    expect(rememberedUnlockLocation(workspace)).toBe(file);
  });

  it("keeps the vault locked under every agent marker, and names the marker on stderr", () => {
    const { workspace, env } = rememberedWorkspace();
    setTTY(process.stdin, true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    for (const name of AGENT_ENV_MARKERS) {
      stderr.mockClear();
      unlockWithRememberedPassphrase(workspace, { ...env, [name]: "1" });
      expect(vaultStatus(workspace).unlocked, name).toBe(false);
      const said = stderr.mock.calls.map((call) => String(call[0]));
      expect(said, name).toHaveLength(1);
      expect(said[0], name).toContain(`not used: this shell carries the agent marker ${name}`);
      expect(said[0], name).not.toContain(PASS);
    }
  });

  it("says nothing on stderr without a terminal, so a hook does not spam", () => {
    const { workspace, env } = rememberedWorkspace();
    setTTY(process.stdin, false);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    unlockWithRememberedPassphrase(workspace, { ...env, CLAUDECODE: "1" });
    expect(vaultStatus(workspace).unlocked).toBe(false);
    expect(stderr).not.toHaveBeenCalled();
  });

  it("still unlocks for the operator's own --agent selector (AMC_AGENT_ID is not a marker)", () => {
    const { workspace, env } = rememberedWorkspace();
    setTTY(process.stdin, true);
    unlockWithRememberedPassphrase(workspace, { ...env, AMC_AGENT_ID: "x" });
    expect(vaultStatus(workspace).unlocked).toBe(true);
  });

  it("says why on stderr in an agent-mode workspace with a terminal", () => {
    const { workspace, env } = rememberedWorkspace();
    setMode(workspace, "agent");
    setTTY(process.stdin, true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    unlockWithRememberedPassphrase(workspace, env);
    expect(vaultStatus(workspace).unlocked).toBe(false);
    expect(stderr.mock.calls.map((call) => String(call[0])).join("")).toContain("not used: this workspace is in agent mode");
  });

  it("refuses a non-terminal `amc vault unlock` with the fix instead of prompting", async () => {
    const { workspace, env } = rememberedWorkspace();
    vi.stubEnv("AMC_VAULT_REMEMBER_FILE", env.AMC_VAULT_REMEMBER_FILE!);
    setTTY(process.stdin, false);
    prompt.mockRejectedValue(new Error("must not prompt"));
    await expect(unlockVaultInteractive(workspace)).rejects.toThrow(
      "Vault passphrase needed: export AMC_VAULT_PASSPHRASE (or AMC_VAULT_PASSPHRASE_FILE) for this shell, or re-run this command from your terminal.");
    expect(prompt).not.toHaveBeenCalled();
    expect(vaultStatus(workspace).unlocked).toBe(false);
  });
});

describe("interactiveOperator", () => {
  const owner = () => tempDir("amc-operator-owner-");
  const agent = () => { const ws = tempDir("amc-operator-agent-"); setMode(ws, "agent"); return ws; };

  it("is ok for stdin a terminal, owner mode and no marker, whatever stdout is (amc shell, pipes)", () => {
    setTTY(process.stdout, false);
    expect(interactiveOperator({ workspace: owner(), env: {}, stdin: { isTTY: true } })).toEqual({ ok: true });
    setTTY(process.stdout, undefined);
    expect(interactiveOperator({ workspace: owner(), env: {}, stdin: { isTTY: true } })).toEqual({ ok: true });
  });

  it("refuses without a terminal on stdin", () => {
    expect(interactiveOperator({ workspace: owner(), env: {}, stdin: { isTTY: false } })).toEqual({ ok: false, reason: "no-tty" });
    expect(interactiveOperator({ workspace: owner(), env: {}, stdin: {} })).toEqual({ ok: false, reason: "no-tty" });
  });

  it("puts a marker before the terminal, agent mode before the marker, and ignores an empty marker", () => {
    expect(interactiveOperator({ workspace: owner(), env: { GEMINI_CLI: "1" }, stdin: { isTTY: false } }))
      .toEqual({ ok: false, reason: "agent-marker", marker: "GEMINI_CLI" });
    expect(interactiveOperator({ workspace: agent(), env: { GEMINI_CLI: "1" }, stdin: { isTTY: true } })).toEqual({ ok: false, reason: "agent-mode" });
    expect(interactiveOperator({ workspace: owner(), env: { CLAUDECODE: "" }, stdin: { isTTY: true } })).toEqual({ ok: true });
  });

  it("puts a decline before agent mode", async () => {
    const fresh = await freshModules();
    fresh.declineRememberedStore();
    expect(fresh.interactiveOperator({ workspace: agent(), env: {}, stdin: { isTTY: true } })).toEqual({ ok: false, reason: "declined" });
  });
});

describe("governance signing from the remembered store asks first", () => {
  it("lists the owner-only commands and the signing prefixes, without option suffixes", () => {
    for (const path of ["policy sign", "lease issue", "studio lan enable", "connect hooks install", "user add", "firewall enable", "notary sign"]) {
      expect(isGovernancePath(path), path).toBe(true);
    }
    expect(isGovernancePath("score")).toBe(false);
    expect(isGovernancePath("useradd")).toBe(false);
    expect(GOVERNANCE_SIGNING_PATHS.some((entry) => entry.includes(" --"))).toBe(false);
  });

  it("locks again on N, and no later call in the process reopens it from the store", async () => {
    const { workspace, env } = rememberedWorkspace();
    setTTY(process.stdin, true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const fresh = await freshModules();
    fresh.unlockWithRememberedPassphrase(workspace, env);
    expect(fresh.vaultStatus(workspace).unlocked).toBe(true);
    prompt.mockResolvedValue({ sign: false });
    await fresh.confirmRememberedUnlock(workspace, "policy sign");
    expect(prompt).toHaveBeenCalledTimes(1);
    const question = JSON.stringify(prompt.mock.calls[0]);
    expect(question).toContain("amc policy sign signs with the keys of this folder. Open them with the passphrase saved in");
    expect(question, "plain words: no environment variable inside the question").not.toMatch(/AMC_[A-Z_]+/);
    expect(prompt.mock.calls[0]![0][0]).toMatchObject({ type: "confirm", default: false });
    expect(promptModules.at(-1), "asked on stderr, never in the command's stdout (skeptic SK-6)").toMatchObject({ output: process.stderr });
    expect(fresh.vaultStatus(workspace).unlocked).toBe(false);
    expect(fresh.rememberedUnlockLocation(workspace)).toBeNull();
    expect(fresh.rememberedStoreDeclined()).toBe(true);
    expect(fresh.operatorRememberedPassphrase(workspace, env)).toBeNull();
  });

  it("keeps the vault unlocked on Y", async () => {
    const { workspace, env, file } = rememberedWorkspace();
    setTTY(process.stdin, true);
    unlockWithRememberedPassphrase(workspace, env);
    prompt.mockResolvedValue({ sign: true });
    await confirmRememberedUnlock(workspace, "firewall enable");
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(vaultStatus(workspace).unlocked).toBe(true);
    expect(rememberedUnlockLocation(workspace)).toBe(file);
  });

  it("asks for each governance path, and never for other commands or the reads", async () => {
    const { workspace, env } = rememberedWorkspace();
    setTTY(process.stdin, true);
    unlockWithRememberedPassphrase(workspace, env);
    prompt.mockResolvedValue({ sign: true });
    for (const path of ["score", "vault status", "user list", "verify", "keys list", "firewall status", "firewall events", "tools list",
      "gateway status", "gateway verify-config", "policy controls", "policy test", "policy scope compile", "policy action logic compile", "connect hooks health", "down", "integrations source observe",
      "trust pin-monitor", "trust freshness", "pass list"]) await confirmRememberedUnlock(workspace, path);
    expect(prompt, "governance reads that sign nothing (skeptic SK-6)").not.toHaveBeenCalled();
    for (const path of ["policy sign", "lease issue", "studio lan enable", "connect hooks install", "integrations source admit", "pass make"]) await confirmRememberedUnlock(workspace, path);
    expect(prompt).toHaveBeenCalledTimes(6);
    expect(vaultStatus(workspace).unlocked).toBe(true);
  });

  it("does not ask when the vault was opened another way (AMC_VAULT_PASSPHRASE or a prompt)", async () => {
    const { workspace } = rememberedWorkspace();
    setTTY(process.stdin, true);
    await confirmRememberedUnlock(workspace, "policy sign");
    expect(prompt).not.toHaveBeenCalled();
  });
});

/** A workspace whose vault exists and is locked, with nothing remembered. */
function lockedWorkspace(): string {
  const workspace = join(tempDir("amc-signing-unlock-"), "ws");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  return workspace;
}

describe("a signing command asks an interactive operator for the passphrase instead of refusing", () => {
  it.each(["firewall enable", "watch profiler-start", "compliance regulatory-check"])(
    "%s asks once on stderr, masked, and leaves the vault unlocked in this process only", async (command) => {
    const workspace = lockedWorkspace();
    setTTY(process.stdin, true);
    prompt.mockResolvedValue({ passphrase: PASS });
    await askToUnlockForSigning(workspace, command);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt.mock.calls[0]![0][0]).toMatchObject({ type: "password", mask: "*" });
    expect(promptModules.at(-1)).toMatchObject({ output: process.stderr });
    expect(vaultStatus(workspace).unlocked).toBe(true);
    expect(process.env.AMC_VAULT_PASSPHRASE ?? "", "never put into the environment children inherit").toBe("");
  });

  it("only accepts a passphrase that opens the vault, and an empty answer continues locked", async () => {
    const workspace = lockedWorkspace();
    setTTY(process.stdin, true);
    prompt.mockResolvedValue({ passphrase: "" });
    await askToUnlockForSigning(workspace, "policy sign");
    const validate = prompt.mock.calls[0]![0][0].validate as (value: string) => true | string;
    expect(validate("not-the-passphrase")).toMatch(/does not open/);
    expect(validate(PASS)).toBe(true);
    expect(validate("")).toBe(true);
    expect(vaultStatus(workspace).unlocked).toBe(false);
  });

  // 2026-11-14: a folder set up by bare amc asked for a passphrase the person had never seen.
  it("offers the passphrase bare amc saved, by name and with no as the default, only when it opens a vault this machine created", async () => {
    const workspace = lockedWorkspace();
    setTTY(process.stdin, true);
    writeFileSync(join(workspace, ".amc", "local-vault-passphrase"), `${PASS}\n`, { mode: 0o600 });
    const anchored = keysetAnchoring(workspace).state === "committed";
    prompt.mockResolvedValueOnce({ useSaved: true }).mockResolvedValue({ passphrase: "" });
    await askToUnlockForSigning(workspace, "user init");
    const first = prompt.mock.calls[0]![0][0] as { type: string; default?: boolean; message: string };
    if (anchored) {
      expect(first).toMatchObject({ type: "confirm", default: false });
      expect(first.message).toContain(".amc/local-vault-passphrase");
      expect(vaultStatus(workspace).unlocked).toBe(true);
    } else {
      expect(first.type, "an unanchored vault's file is never offered").toBe("password");
    }
    expect(process.env.AMC_VAULT_PASSPHRASE ?? "").toBe("");
  });

  it("asks for nothing more after a no to the passphrase that AMC saved, and says how to go on", async () => {
    const workspace = lockedWorkspace();
    setTTY(process.stdin, true);
    writeFileSync(join(workspace, ".amc", "local-vault-passphrase"), `${PASS}\n`, { mode: 0o600 });
    if (keysetAnchoring(workspace).state !== "committed") return; // then AMC never offers the file
    const fresh = await freshModules();
    prompt.mockResolvedValue({ useSaved: false });
    await fresh.askToUnlockForSigning(workspace, "policy sign");
    await fresh.unlockSavedForReading(workspace);
    expect(fresh.vaultStatus(workspace).unlocked).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(1);
    const { VAULT_LOCKED_MESSAGE } = await import("../src/vault/vaultLockedError.js");
    await expect(fresh.opensAfterRefusal(new Error(VAULT_LOCKED_MESSAGE), workspace, "policy sign")).rejects.toThrow("type amc policy sign again and answer y");
    await expect(fresh.unlockBeforeQuestions(workspace, "policy sign", "Nothing changed.")).rejects.toThrow("Nothing changed. AMC signed nothing, because you answered no.");
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("keeps the refusal for agents, shells without a terminal, reads and other commands", async () => {
    const workspace = lockedWorkspace();
    setTTY(process.stdin, false);
    await askToUnlockForSigning(workspace, "firewall enable");
    setTTY(process.stdin, true);
    for (const name of AGENT_ENV_MARKERS) await askToUnlockForSigning(workspace, "firewall enable", { ...process.env, [name]: "1" });
    for (const path of ["firewall status", "score", "keys rotate", "vault unlock", "init", "trust pin-monitor",
      "watch profiler-status", "watch profiler-anomalies", "compliance regulatory-gap"]) await askToUnlockForSigning(workspace, path);
    expect(prompt).not.toHaveBeenCalled();
    expect(vaultStatus(workspace).unlocked).toBe(false);
  });

  it("does not ask when the passphrase comes from the environment or the vault is open", async () => {
    const workspace = lockedWorkspace();
    setTTY(process.stdin, true);
    await askToUnlockForSigning(workspace, "firewall enable", { ...process.env, AMC_VAULT_PASSPHRASE_FILE: "/nowhere" });
    await askToUnlockForSigning(workspace, "firewall enable", { ...process.env, AMC_VAULT_PASSPHRASE: "x" });
    expect(prompt).not.toHaveBeenCalled();
  });

  it("does not ask after the operator declined to sign from the remembered store", async () => {
    const { workspace, env } = rememberedWorkspace();
    setTTY(process.stdin, true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const fresh = await freshModules();
    fresh.unlockWithRememberedPassphrase(workspace, env);
    prompt.mockResolvedValue({ sign: false });
    await fresh.confirmRememberedUnlock(workspace, "firewall enable");
    prompt.mockClear();
    await fresh.askToUnlockForSigning(workspace, "firewall enable");
    expect(prompt).not.toHaveBeenCalled();
  });
});

it.each([
  ["user add", ["--username", "tom", "--role", "APPROVER"]],
  ["user init", ["--username", "tom"]],
  ["user password", ["tom"]],
  ["workorder create", ["--title", "Review", "--risk", "low", "--mode", "simulate"]],
  ["target set", ["--name", "review"]],
  ["pass make", ["--name", "report"]],
  ["vault dsar open", ["access"]],
  ["compliance init", []]
] as const)("%s stops at a no to the saved keys", async (path, args) => {
  const { workspace, file } = rememberedWorkspace(), cwd = process.cwd();
  const operator = await freshModules();
  const program = await (await import("./helpers/cliProgram.js")).cliProgram();
  vi.stubEnv("AMC_VAULT_REMEMBER_FILE", file);
  setTTY(process.stdin, true);
  prompt.mockResolvedValueOnce({ sign: false }).mockRejectedValue(new Error("Asked for another answer"));
  try {
    process.chdir(workspace);
    await expect(program.parseAsync([...path.split(" "), ...args], { from: "user" })).rejects.toMatchObject({
      message: `AMC signed nothing, because you answered no. To go on, type amc ${path} again and answer y.`
    });
    expect(prompt).toHaveBeenCalledOnce();
    expect(operator.vaultStatus(workspace).unlocked).toBe(false);
    expect(operator.rememberedUnlockLocation(workspace)).toBeNull();
  } finally { process.chdir(cwd); }
}, 120_000);

it("a no to the folder's own saved passphrase stops user add before its password", async () => {
  const workspace = lockedWorkspace(), operator = await freshModules();
  writeFileSync(join(workspace, ".amc", "local-vault-passphrase"), `${PASS}\n`, { mode: 0o600 });
  setTTY(process.stdin, true);
  prompt.mockResolvedValueOnce({ useSaved: false });
  await expect(operator.askToUnlockForSigning(workspace, "user add")).rejects.toThrow("type amc user add again and answer y.");
  expect(prompt).toHaveBeenCalledOnce();
  expect(prompt.mock.calls[0]![0][0]).toMatchObject({ type: "confirm", default: false, name: "useSaved" });
  expect(operator.vaultStatus(workspace).unlocked).toBe(false);
});

it("the watch offer in amc connect stops when the person declines the saved keys", async () => {
  const { workspace, env } = rememberedWorkspace(), operator = await freshModules();
  setTTY(process.stdin, true);
  operator.unlockWithRememberedPassphrase(workspace, env);
  vi.spyOn(await import("../src/studio/studioBridge.js"), "requireStudioBridgeBase").mockReturnValue("http://127.0.0.1:49408");
  const unlock = vi.spyOn(await import("../src/vault/vaultCli.js"), "unlockVaultInteractive").mockRejectedValue(new Error("Asked again"));
  const { connectWatchDeps } = await import("../src/studio/connectWatchIo.js");
  prompt.mockResolvedValueOnce({ sign: false });
  await expect(connectWatchDeps(workspace).install("codex", "default")).rejects.toThrow("type amc connect hooks install again and answer y.");
  expect(unlock).not.toHaveBeenCalled();
  expect(prompt).toHaveBeenCalledOnce();
  expect(operator.vaultStatus(workspace).unlocked).toBe(false);
});

it("plans stay readable after a no and commands that need signed answers stop", async () => {
  const { workspace, env } = rememberedWorkspace(), operator = await freshModules();
  setTTY(process.stdin, true);
  operator.unlockWithRememberedPassphrase(workspace, env);
  prompt.mockResolvedValueOnce({ sign: false });
  await operator.confirmRememberedUnlock(workspace, "connect hooks install");
  for (const path of ["connect hooks install", "connect hooks remove"]) {
    await operator.askToUnlockForSigning(workspace, path, env, { dryRun: true });
    await expect(operator.askToUnlockForSigning(workspace, path, env)).rejects.toThrow(`type amc ${path} again and answer y.`);
  }
  for (const path of ["user revoke", "studio lan enable", "studio lan disable", "backup create", "backup open",
    "backup restore", "keys rotate", "keys revoke", "vault rotate-keys", "vault passphrase", "pass make", "pass end", "budgets sign",
    "tools sign", "compliance init", "compliance regulatory-check", "watch profiler-start",
    ...["open", "search", "review", "request-erasure-approval", "export", "erase", "rectification-note", "close"].map(name => `vault dsar ${name}`)]) {
    await expect(operator.askToUnlockForSigning(workspace, path, env)).rejects.toThrow(`type amc ${path} again and answer y.`);
  }
  for (const path of ["policy pack apply", "pass list", "budgets verify", "tools verify", "compliance report", "compliance regulatory-gap", "watch profiler-status", "vault dsar report"])
    await operator.askToUnlockForSigning(workspace, path, env);
  expect(prompt).toHaveBeenCalledOnce();
  expect(operator.vaultStatus(workspace).unlocked).toBe(false);
});

it("residency-policy asks about the saved passphrase only when setting a region", async () => {
  const operator = await freshModules();
  const vault = await import("../src/vault/vault.js");
  const program = await (await import("./helpers/cliProgram.js")).cliProgram();
  const { workspace, file } = rememberedWorkspace();
  vi.stubEnv("AMC_VAULT_REMEMBER_FILE", file);
  setTTY(process.stdin, true);
  prompt.mockResolvedValue({ sign: true });
  const applied = vi.fn();
  program.commands.find(cmd => cmd.name() === "residency-policy")!.action(applied);
  const cwd = process.cwd();
  try {
    process.chdir(workspace);
    for (const args of [[], ["--list"], ["--region", "eu"]]) {
      await program.parseAsync(["residency-policy", ...args], { from: "user" });
      expect(prompt).toHaveBeenCalledTimes(args.includes("--region") ? 1 : 0);
      expect(operator.vaultStatus(workspace).unlocked).toBe(args.includes("--region"));
    }
    expect(applied).toHaveBeenCalledTimes(3);
  } finally { process.chdir(cwd); vault.lockVault(workspace); }
}, 120_000);

it.each(["agent", "provider"])("%s add asks for the passphrase first and Enter leaves the agent unchanged", async name => {
  const workspace = lockedWorkspace(), cwd = process.cwd();
  vi.stubEnv("AMC_HOME", join(workspace, "home"));
  vi.stubEnv("AMC_VAULT_REMEMBER", "0");
  for (const key of ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) vi.stubEnv(key, undefined);
  const operator = await freshModules();
  const program = await (await import("./helpers/cliProgram.js")).cliProgram();
  const { getAgentPaths } = await import("../src/fleet/paths.js");
  const path = getAgentPaths(workspace, "default").agentConfig, before = readFileSync(path);
  setTTY(process.stdin, true);
  prompt.mockResolvedValue({ passphrase: "" });
  try {
    process.chdir(workspace);
    await expect(program.parseAsync([name, "add"], { from: "user" })).rejects.toThrow(
      name === "agent" ? "No agent was added." : "The AI of this agent was not changed.");
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt.mock.calls[0]![0]).toEqual([expect.objectContaining({
      type: "password", mask: "*", name: "passphrase", message: expect.stringContaining("amc " + name + " add")
    })]);
    expect(operator.vaultStatus(workspace).unlocked).toBe(false);
    expect(readFileSync(path)).toEqual(before);
  } finally { process.chdir(cwd); }
}, 120_000);

it.each(["EOF", "Ctrl+C"])("locks the remembered keys when the signing prompt ends with %s", async reason => {
  const { workspace, env } = rememberedWorkspace(), operator = await freshModules();
  setTTY(process.stdin, true);
  operator.unlockWithRememberedPassphrase(workspace, env);
  prompt.mockRejectedValueOnce(new Error(reason));
  await expect(operator.confirmRememberedUnlock(workspace, "policy sign")).rejects.toThrow(reason);
  expect(operator.vaultStatus(workspace).unlocked).toBe(false);
  expect(operator.rememberedUnlockLocation(workspace)).toBeNull();
  operator.unlockWithRememberedPassphrase(workspace, env);
  expect(operator.vaultStatus(workspace).unlocked).toBe(false);
});

it("Enter goes on after amc account, because the person asked for exactly this signature", async () => {
  const { workspace, env } = rememberedWorkspace(), operator = await freshModules();
  setTTY(process.stdin, true);
  operator.unlockWithRememberedPassphrase(workspace, env);
  prompt.mockImplementationOnce(([question]) => ({ sign: question.default }));
  await operator.confirmRememberedUnlock(workspace, "account");
  expect(operator.vaultStatus(workspace).unlocked).toBe(true);
});

it.each(["", PASS])("asks once across the pre-action and the account action for answer %s", async passphrase => {
  const workspace = lockedWorkspace(), operator = await freshModules();
  setTTY(process.stdin, true);
  prompt.mockResolvedValueOnce({ passphrase }).mockResolvedValue({ passphrase: PASS });
  await operator.askToUnlockForSigning(workspace, "account");
  await operator.askToUnlockForSigning(workspace, "account");
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(operator.vaultStatus(workspace).unlocked).toBe(passphrase !== "");
});

it("keeps the remembered location for the operator", () => {
  const { workspace, env, file } = rememberedWorkspace();
  setTTY(process.stdin, true);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  unlockWithRememberedPassphrase(workspace, { ...env, GEMINI_CLI: "1" });
  expect(stderr.mock.calls.flat().join("")).not.toContain(file);
});

it("keeps the folder passphrase separate from the key of its credential store", async () => {
  const { workspace, env } = rememberedWorkspace(), operator = await freshModules();
  const store = join(workspace, "keys");
  operator.rememberStoreKey(store, "first", "file", env);
  operator.renewStoreKey(store, "first", "second", env);
  expect(operator.rememberedStoreKey(store, env)).toBe("second");
  expect(operator.forgetStoreKey(store, env)).toBe(true);
  expect(operator.rememberedStoreKey(store, env)).toBeNull();
  expect(operator.getRememberedVaultPassphrase(workspace, env)?.passphrase).toBe(PASS);
});

function signedState(workspace: string) {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const files = ["tools.yaml", "action-policy.yaml"].flatMap(name => [name, `${name}.sig`]);
    return { records: ledger.getAllEvents().map(row => row.event_hash), files: files.map(name => readFileSync(join(workspace, ".amc", name))) };
  } finally { ledger.close(); }
}

it.each([
  ["bring", "skills", "skills review", "Nothing was copied.", "go"],
  ["bring", "helpers", "There is no helper to bring.", "Nothing was saved.", "go"],
  ["mcp bring", "--from claude-code --yes", "There are no tool programs to copy here.", "Nothing was copied.", null],
  ["mcp bring", "--from codex --yes", "There are no tool programs to copy here.", "Nothing was copied.", "go"],
  ["mcp review", "notes --yes", "add one with amc mcp add.", "Nothing was allowed.", null],
  ["rules bring", "settings.json", "Nothing changed.", "Nothing changed.", "yes"],
  ["rules update", "", "Nothing changed.", "Nothing changed.", "yes"]
] as const)("%s %s asks for the keys only when it has something to sign and stops at a no", async (path, args, empty, refusal, choice) => {
  const home = realpathSync(tempDir("amc-signing-home-")), amcHome = join(home, "amc");
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", amcHome);
  vi.stubEnv("AMC_CLAUDE_HOME", join(home, ".claude"));
  const { workspace, file } = rememberedWorkspace(), operator = await freshModules();
  const program = await (await import("./helpers/cliProgram.js")).cliProgram();
  const cwd = process.cwd(), previous = process.exitCode, argv = process.argv;
  vi.stubEnv("AMC_VAULT_REMEMBER_FILE", file);
  setTTY(process.stdin, true);
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const run = async (): Promise<void> => {
    process.exitCode = undefined;
    await program.parseAsync(`${path} ${args}`.trim().split(" "), { from: "user" });
  };
  try {
    process.chdir(workspace);
    if (args === "skills") {
      // Record the follow-up command without starting the test runner again.
      putFiles(home, { "next.cjs": 'require("node:fs").appendFileSync("next", process.argv.slice(2).join(" ") + "\\n");' });
      process.argv = [process.execPath, join(home, "next.cjs")];
    }
    const before = signedState(workspace);
    if (path === "rules bring") putFiles(workspace, { "settings.json": "{}" });
    if (path === "rules update") prompt.mockResolvedValueOnce({ yes: false });
    await run();
    if (args === "skills") expect(readFileSync(join(workspace, "next"), "utf8").trim()).toBe(empty);
    else expect([...out.mock.calls, ...err.mock.calls].flat().join("\n")).toContain(empty);
    expect(prompt).toHaveBeenCalledTimes(path === "rules update" ? 1 : 0);
    if (path === "rules update") expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ name: "yes" })]);
    expect(signedState(workspace)).toEqual(before);
    prompt.mockClear();
    err.mockClear();

    const server = { command: process.execPath, args: ["-e", "0"] };
    const review = JSON.stringify({ schemaVersion: 1, server: { id: "notes", ...server } });
    if (args === "helpers") putFiles(home, { ".claude/agents/notes.md": "---\nname: notes\ndescription: Review notes.\n---\nRead the notes.\n" });
    if (args === "skills") putFiles(home, { ".codex/skills/notes/SKILL.md": "---\nname: notes\ndescription: Makes notes.\n---\nWrite a note.\n" });
    if (args.includes("claude-code")) putFiles(home, { ".claude/CLAUDE.md": "", ".claude.json": JSON.stringify({ mcpServers: { notes: server } }) });
    const codex = args.includes("codex") ? standInCodex(home, "[]") : null;
    if (codex) {
      vi.stubEnv("PATH", codex.bin);
      putFiles(home, { ".codex/config.toml": "[mcp_servers.notes]\n" });
    }
    if (path === "mcp review") putFiles(amcHome, { "mcp/notes.json": review });
    if (path === "rules bring") putFiles(workspace, { "settings.json": JSON.stringify({ permissions: { deny: ["Bash(npm publish:*)"] } }) });
    if (choice) prompt.mockResolvedValueOnce({ [choice]: true });
    prompt.mockResolvedValueOnce({ sign: false }).mockRejectedValue(new Error("Asked for another answer"));
    await run();
    expect(err).toHaveBeenCalledWith(`${refusal} AMC signed nothing, because you answered no. To go on, type amc ${path} again and answer y.`);
    expect(process.exitCode).toBe(1);
    expect(prompt).toHaveBeenCalledTimes(choice ? 2 : 1);
    if (choice) expect(prompt).toHaveBeenNthCalledWith(1, [expect.objectContaining({ name: choice })]);
    expect(prompt).toHaveBeenLastCalledWith([expect.objectContaining({
      type: "confirm", name: "sign", default: false,
      message: `amc ${path} signs with the keys of this folder. Open them with the passphrase saved in ${file}?`
    })]);
    expect(operator.vaultStatus(workspace).unlocked).toBe(false);
    expect(operator.rememberedUnlockLocation(workspace)).toBeNull();
    expect(signedState(workspace)).toEqual(before);
    expect(existsSync(join(workspace, ".amc/agents/notes.md"))).toBe(false);
    expect(existsSync(join(amcHome, "skills/notes"))).toBe(false);
    if (args === "skills") expect(readFileSync(join(workspace, "next"), "utf8").trim()).toBe(empty);
    if (codex) expect(existsSync(codex.asked)).toBe(false);
    const saved = join(amcHome, "mcp/notes.json");
    if (path === "mcp review") {
      expect(readFileSync(saved, "utf8")).toBe(review);
      expect(readdirSync(join(amcHome, "mcp"))).toEqual(["notes.json"]);
    } else expect(existsSync(saved)).toBe(false);
  } finally { process.chdir(cwd); process.exitCode = previous; process.argv = argv; }
}, 120_000);
