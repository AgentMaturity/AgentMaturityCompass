import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ vaultExists: false, opensWith: "", answers: {} as Record<string, unknown>, asked: [] as Array<{ name: string; validate?: (v: string) => unknown }>, events: [] as string[], remembered: null as null | { passphrase: string; backend: "file" } }));
vi.mock("../src/vault/vault.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/vault/vault.js")>()), vaultExists: () => seam.vaultExists, vaultOpensWith: (_ws: string, passphrase: string) => passphrase === seam.opensWith }));
vi.mock("inquirer", async importOriginal => ({
  ...(await importOriginal<typeof import("inquirer")>()), default: { prompt: async (questions: Array<{ name: string; validate?: (v: string) => unknown }>) => {
  seam.asked.push(...questions);
  return Object.fromEntries(questions.map((question) => [question.name, seam.answers[question.name]]));
} } }));
vi.mock("../src/vault/passphraseStore.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/vault/passphraseStore.js")>()),
  getRememberedVaultPassphrase: () => { seam.events.push("load"); return seam.remembered; },
  rememberEnabled: (env: NodeJS.ProcessEnv = process.env) => !["0", "false", "off", "no"].includes((env.AMC_VAULT_REMEMBER ?? "").trim().toLowerCase()),
  rememberedLocation: () => "the store",
  rememberedStores: () => "the macOS Keychain (service amc-vault) or /home/x/.config/amc/vault-credentials.json",
  rememberVaultPassphrase: () => { seam.events.push("store"); return { backend: "file", location: "/home/x/.config/amc/vault-credentials.json" }; }
}));

vi.mock("../src/cli-trust-pin-command.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/cli-trust-pin-command.js")>()),
  offerMonitorPin: async (workspace: string, canPrompt: boolean) => { seam.events.push(`offer ${workspace} ${canPrompt}`); }
}));

import { ensureUpVaultPassphrase, finishUp, printConsoleSignInStep, printUpSummary } from "../src/studio/oneCommandUp.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";

const roots: string[] = [];
// The vitest worker inherits CLAUDECODE from a Claude Code shell; amc up refuses the store under it (LIVE-VAULT-01). A CI
// runner sets CI/GITHUB_ACTIONS, under which amc up never generates a passphrase (LIVE-VAULT-03).
beforeEach(() => { for (const name of [...AGENT_ENV_MARKERS, "CI", "GITHUB_ACTIONS", "AMC_VAULT_REMEMBER", "AMC_VAULT_PASSPHRASE_FILE"]) vi.stubEnv(name, undefined); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  seam.vaultExists = false;
  seam.opensWith = "";
  seam.answers = {};
  seam.asked = [];
  seam.events = [];
  seam.remembered = null;
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function logged(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { const line = stripVTControlCharacters(args.join(" ")); lines.push(line); seam.events.push(line); });
  return lines;
}

// T-143: amc up asks about the monitor pin by the rule amc init uses, which needs to know whether the person typed the
// passphrase in this command (the pin asks for it again at its own prompt).
describe("whether amc up's passphrase was typed by the person", () => {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  afterEach(() => {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  it("is true for an entered or chosen-own passphrase, false for an exported, generated, remembered or saved one", async () => {
    logged();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true, writable: true });
    seam.vaultExists = true; seam.opensWith = "the-real-vault-pass"; seam.answers = { entered: "the-real-vault-pass", rememberChoice: false };
    expect(await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).toBe(true);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    seam.vaultExists = false; seam.answers = { choice: "custom", value: "my-own-passphrase", rememberChoice: false };
    expect(await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).toBe(true);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    seam.answers = { choice: "auto" };
    expect(await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).toBe(false);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "exported");
    expect(await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).toBe(false);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    seam.remembered = { passphrase: "remembered-pass", backend: "file" }; seam.vaultExists = false;
    expect(await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).toBe(false);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    seam.remembered = null;
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true, writable: true });
    expect(await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).toBe(false);
  });
});

// T-143: the fresh start of amc up ends with the console sign-in step, then the pin offer last (the offer clears
// AMC_VAULT_PASSPHRASE), asked by the one rule amc init uses.
describe("the end of amc up", () => {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  afterEach(() => {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  it("prints the sign-in step, then offers the pin, prompting only a person at a terminal who typed the passphrase", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-up-finish-"));
    roots.push(root);
    logged();
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true, writable: true });
    await finishUp(root, "http://127.0.0.1:1/console", true);
    expect(seam.events.length).toBe(2);
    expect(seam.events[0]).toContain("Sign in to AMC");
    expect(seam.events[1]).toBe(`offer ${root} true`);
    seam.events = [];
    await finishUp(root, "http://127.0.0.1:1/console", false);
    expect(seam.events.at(-1)).toBe(`offer ${root} false`);
    seam.events = [];
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true, writable: true });
    await finishUp(root, "http://127.0.0.1:1/console", true);
    expect(seam.events.at(-1)).toBe(`offer ${root} false`);
  });

  // A fresh amc up starts a real Studio daemon, so the wiring is checked in the source: the up action ends with finishUp.
  it("is what the fresh-start path of the amc up action ends with", () => {
    const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");
    const upAction = cli.slice(cli.indexOf('.command("up")'), cli.indexOf('const hostCmd = program.command("host")'));
    expect(upAction.trimEnd()).toMatch(/await finishUp\(workspace, `http:\/\/\$\{state\.host\}:\$\{state\.apiPort\}\/console`, typedPassphrase, linked\);\n\s*\}\);$/);
    // The separate foreground console also prints sign-in help. Up delegates the whole step to finishUp.
    expect(upAction).not.toContain("printConsoleSignInStep(");
  });
});

describe("amc up in a non-interactive shell (B1)", () => {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  beforeEach(() => { Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true, writable: true }); });
  afterEach(() => {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  it("announces the generated passphrase before it tries to store it", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(process.env.AMC_VAULT_PASSPHRASE).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(seam.events.slice(0, 3)).toEqual(["load", "No vault passphrase found in a non-interactive shell; generated one for this workspace.", "store"]);
    expect(seam.events.join("\n")).not.toContain(process.env.AMC_VAULT_PASSPHRASE!);
  });

  it("never prints the generated passphrase or an export line for it, and names the store the operator's terminal reads", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    const lines = logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(lines.some((line) => line.includes("export AMC_VAULT_PASSPHRASE="))).toBe(false);
    expect(lines.join("\n")).not.toContain(process.env.AMC_VAULT_PASSPHRASE!);
    expect(lines.join("\n")).toContain("Your own terminal (same user, same AMC_HOME) unlocks from that store; export AMC_VAULT_PASSPHRASE for other hosts.");
  });

  it.each(["CI", "GITHUB_ACTIONS"])("does not generate a passphrase on a CI runner (%s set), whose store dies with the job (LIVE-VAULT-03)", async (name) => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv(name, "true");
    const lines = logged();
    const error = (await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/^A CI runner's remembered store does not outlive the job, so amc up does not generate a passphrase here\.\n🔐 Vault passphrase required in non-interactive shells\./);
    expect(error.message).toContain("Option 2 — first-time setup in a terminal (remembers a generated passphrase):");
    expect(seam.events).not.toContain("store");
    expect(lines.join("\n")).not.toContain("generated one");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  });

  it("with AMC_VAULT_REMEMBER=0 and no vault, refuses to generate instead of failing after it (Linux D4)", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_REMEMBER", "0");
    const lines = logged();
    await expect(ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).rejects.toThrow(/^🔐 Vault passphrase required in non-interactive shells\.\n\nOption 1 — set passphrase/);
    expect(seam.events).not.toContain("store");
    expect(seam.events).not.toContain("load");
    expect(lines.join("\n")).not.toContain("generated one");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  });

  it("with AMC_VAULT_REMEMBER=0 and a vault, names the opt-out instead of stores it does not read", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_REMEMBER", "0");
    seam.vaultExists = true;
    logged();
    const error = (await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toContain("already has a vault");
    expect(error.message).toContain("remembering is disabled by AMC_VAULT_REMEMBER=0");
    expect(error.message).not.toContain("vault-credentials.json");
    expect(seam.events).not.toContain("load");
  });

  it("never invents a passphrase for a vault that already exists", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    seam.vaultExists = true;
    logged();
    await expect(ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).rejects.toThrow(/already has a vault.*AMC_VAULT_PASSPHRASE or in the macOS Keychain/);
    expect(seam.events).not.toContain("store");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  });

  it("does not read the remembered store in a shell carrying an agent marker (LIVE-VAULT-01)", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("CLAUDECODE", "1");
    seam.remembered = { passphrase: "remembered-up-pass-123", backend: "file" };
    logged();
    await expect(ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).rejects.toThrow(
      /This shell carries the agent marker CLAUDECODE, so amc up does not use a remembered vault passphrase here\. Export AMC_VAULT_PASSPHRASE deliberately/);
    expect(seam.events).not.toContain("load");
    expect(seam.events).not.toContain("store");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  });
});

// 2026-11-14: amc up in a terminal offered a new passphrase for a vault that already existed, failed the unlock, and
// remembered the wrong passphrase. A vault that exists is asked for its own passphrase, checked before use.
describe("amc up in a terminal with a vault that already exists", () => {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  beforeEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true, writable: true });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    seam.vaultExists = true;
    seam.opensWith = "the-real-vault-pass";
  });
  afterEach(() => {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  function workspaceWithSavedFile(value: string): string {
    const root = mkdtempSync(join(tmpdir(), "amc-up-existing-"));
    roots.push(root);
    mkdirSync(join(root, ".amc"));
    writeFileSync(join(root, ".amc", "local-vault-passphrase"), `${value}\n`, { mode: 0o600 });
    return root;
  }

  it("never offers to generate one: it asks for the vault's passphrase and refuses one that does not open it", async () => {
    seam.answers = { entered: "the-real-vault-pass", rememberChoice: true };
    logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(seam.asked.map((question) => question.name)).toEqual(["entered", "rememberChoice"]);
    const validate = seam.asked[0]!.validate!;
    expect(validate("a-new-generated-one")).toBe("That passphrase does not open this vault.");
    expect(validate("the-real-vault-pass")).toBe(true);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("the-real-vault-pass");
    expect(seam.events).toContain("store");
  });

  it("offers the passphrase bare amc saved only when it opens the vault, and uses it on a yes", async () => {
    seam.answers = { useSaved: true, rememberChoice: false };
    logged();
    expect(await ensureUpVaultPassphrase(workspaceWithSavedFile("the-real-vault-pass"), true), "a saved passphrase was not typed").toBe(false);
    expect(seam.asked.map((question) => question.name)).toEqual(["useSaved", "rememberChoice"]);
    // No key set committed on this machine (a clone, a copy, a 1.x vault): "no" is the default answer (SH-SANDBOX-07).
    expect((seam.asked[0] as { default?: boolean }).default).toBe(false);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("the-real-vault-pass");
    expect(seam.events).not.toContain("store");
  });

  it("does not offer a saved file that does not open the vault, and asks instead when the offer is declined", async () => {
    seam.answers = { useSaved: false, entered: "the-real-vault-pass", rememberChoice: false };
    logged();
    await ensureUpVaultPassphrase(workspaceWithSavedFile("some-other-vault-pass"), true);
    expect(seam.asked.map((question) => question.name)).toEqual(["entered", "rememberChoice"]);
    seam.asked = [];
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    await ensureUpVaultPassphrase(workspaceWithSavedFile("the-real-vault-pass"), true);
    expect(seam.asked.map((question) => question.name)).toEqual(["useSaved", "entered", "rememberChoice"]);
  });

  it("does not use a remembered passphrase that no longer opens the vault", async () => {
    seam.remembered = { passphrase: "a-wrong-remembered-one", backend: "file" };
    seam.answers = { entered: "the-real-vault-pass", rememberChoice: true };
    const lines = logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(lines.join("\n")).toContain("does not open this workspace's vault, so it is not used");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("the-real-vault-pass");
    expect(seam.events).toContain("store");
  });

  it("creates and remembers a new passphrase when there is no vault, without ever showing it", async () => {
    seam.vaultExists = false;
    seam.answers = { choice: "auto" };
    const lines = logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(seam.asked.map((question) => question.name), "the choice already said remember").toEqual(["choice"]);
    expect(process.env.AMC_VAULT_PASSPHRASE).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(seam.events).toContain("store");
    const labels = JSON.stringify(seam.asked);
    expect(labels).toContain("Let AMC create and remember one (recommended)");
    expect(labels).toContain("Enter my own");
    expect(`${labels}\n${lines.join("\n")}`).not.toContain(process.env.AMC_VAULT_PASSPHRASE!);
    expect(lines.join("\n")).toContain("remembered in /home/x/.config/amc/vault-credentials.json");
  });

  it("with remembering off, shows a created passphrase once with a save-it-now line", async () => {
    seam.vaultExists = false;
    seam.answers = { choice: "auto" };
    const lines = logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", false);
    expect(seam.asked.map((question) => question.name)).toEqual(["choice"]);
    expect(JSON.stringify(seam.asked)).not.toContain(process.env.AMC_VAULT_PASSPHRASE!);
    expect(seam.events).not.toContain("store");
    const shown = lines.join("\n");
    expect(shown).toContain("Save this vault passphrase now");
    expect(shown.split(process.env.AMC_VAULT_PASSPHRASE!).length - 1, "printed exactly once").toBe(1);
  });

  it("asks whether to remember a passphrase the operator entered", async () => {
    seam.vaultExists = false;
    seam.answers = { choice: "custom", value: "my-own-passphrase", rememberChoice: false };
    logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    // CLI-07: the passphrase is asked twice (entry and repeat) before anything is created.
    expect(seam.asked.map((question) => question.name)).toEqual(["choice", "value", "value", "rememberChoice"]);
    expect(seam.events).not.toContain("store");
  });
});

// Follow-up 3: amc up honours AMC_VAULT_PASSPHRASE_FILE through the one reader (src/vault/passphraseFile.ts), before
// the remembered store, and a file it refuses is never replaced by a remembered, prompted or generated passphrase.
describe("amc up with AMC_VAULT_PASSPHRASE_FILE", () => {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  beforeEach(() => { Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true, writable: true }); });
  afterEach(() => {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });
  const secret = (mode: number): string => {
    const dir = mkdtempSync(join(tmpdir(), "amc-up-file-"));
    roots.push(dir);
    writeFileSync(join(dir, "vault.pass"), "up-file-passphrase-123\n", { mode });
    chmodSync(join(dir, "vault.pass"), mode);
    return join(dir, "vault.pass");
  };

  it("uses a private file and never reads the remembered store", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", secret(0o600));
    seam.remembered = { passphrase: "remembered-up-pass-123", backend: "file" };
    const lines = logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("up-file-passphrase-123");
    expect(seam.events).not.toContain("load");
    expect(seam.events).not.toContain("store");
    expect(lines.join("\n")).not.toContain("up-file-passphrase-123");
  });

  it("refuses a file the reader refuses, generating and storing nothing", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", secret(0o666));
    logged();
    await expect(ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true)).rejects.toThrow(/^AMC_VAULT_PASSPHRASE_FILE was not used, so the vault stays locked: .*group- or world-writable/);
    expect(seam.events).not.toContain("load");
    expect(seam.events).not.toContain("store");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  });

  it("lets AMC_VAULT_PASSPHRASE win over the file", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "explicit-up-pass-123");
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", "/nonexistent/amc-up-passphrase");
    logged();
    await ensureUpVaultPassphrase("/nonexistent/amc-up-ws", true);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("explicit-up-pass-123");
  });
});

describe("amc up names the console sign-in step (B2)", () => {
  it("prints no setup or pin instructions after showing a chat link", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-up-browser-"));
    roots.push(workspace);
    const lines = logged();
    await finishUp(workspace, "http://127.0.0.1:3212/console", false, true);
    const printed = lines.join("\n");
    expect(printed).toBe("");
    expect(printed).not.toContain("amc user init");
    expect(printed).not.toContain("AMC_VAULT_PASSPHRASE");
  });

  it("says how to create the first account while none exists, and nothing after", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-up-signin-"));
    roots.push(workspace);
    const lines = logged();
    printConsoleSignInStep(workspace, "http://127.0.0.1:3212/console");
    expect(lines.join("\n")).toContain("amc user init --username <you>");
    expect(lines.join("\n")).toContain("http://127.0.0.1:3212/console");
    // Without a terminal the remembered passphrase is not used, so a password file alone meets a locked vault (final review).
    expect(lines.join("\n")).toContain("Without a terminal, export AMC_VAULT_PASSPHRASE (or set AMC_VAULT_PASSPHRASE_FILE) first, "
      + "then run amc user init --username <you> --password-file <file>.");
    lines.length = 0;
    mkdirSync(join(workspace, ".amc"));
    writeFileSync(join(workspace, ".amc", "users.yaml"), "users: []\n");
    printConsoleSignInStep(workspace, "http://127.0.0.1:3212/console");
    expect(lines).toEqual([]);
  });
});

it.each(["new", "running", "linked", "untrusted"])("up gives the person the address and next step for a %s start", async kind => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-up-summary-"));
  roots.push(workspace);
  const out: string[] = [], errors: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(text => { out.push(String(text)); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation(text => { errors.push(String(text)); return true; });
  vi.spyOn(await import("../src/diagnostic/runReportResolution.js"), "latestRunSummary").mockReturnValue(null);
  const inbox = vi.spyOn(await import("../src/approvals/approvalInbox.js"), "listApprovalInbox").mockReturnValue([]);
  const state = { pid: process.pid, startedTs: Date.now(), host: kind === "running" ? "::1" : "127.0.0.1",
    currentAgent: "desk", apiPort: 51327, gatewayPort: 0, proxyPort: 0, dashboardPort: 0,
    logFile: join(workspace, "up.log"), vaultUnlocked: true, untrustedConfig: kind === "untrusted" };
  expect(await printUpSummary(workspace, state, kind === "linked", kind === "running")).toBe(false);
  if (kind === "linked") expect(out.join("")).not.toMatch(/http:|amc down/);
  else {
    expect(out[0]).toBe(kind === "running" ? "AMC is already running in this folder. Open http://[::1]:51327/console\n" : "AMC is running. Open http://127.0.0.1:51327/console\n");
    expect(out.at(-1)).toBe("To stop AMC, type amc down. More addresses: amc status.\n");
  }
  if (kind === "untrusted") {
    expect(inbox).not.toHaveBeenCalled();
    expect(errors.join("")).toContain("AMC could not check some signed settings. Type amc doctor.");
    expect(out.join("")).not.toContain("Latest score");
  } else {
    expect(out.join("")).toContain("Nothing from desk waits for your yes.\n");
    expect(out.join("")).toContain("desk: AMC is not set up in this folder yet. Open a chat here, and AMC sets it up. Open a chat: amc chat\n");
  }
});

it.each([true, false])("without a terminal amc up explains how to open the vault with a local passphrase file present (%s)", async kept => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-up-kept-")));
  roots.push(workspace);
  mkdirSync(join(workspace, ".amc"));
  const file = join(workspace, ".amc", "local-vault-passphrase");
  if (kept) writeFileSync(file, "amc-kept-fixture", { mode: 0o600 });
  seam.vaultExists = true;
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const tty = process.stdin.isTTY;
  try {
    process.stdin.isTTY = false;
    const result: unknown = await ensureUpVaultPassphrase(workspace, true, true).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(Error);
    const { message } = result as Error;
    expect(message.includes(`AMC keeps it in ${file} and uses it only after your yes.`)).toBe(kept);
    expect(message).toContain("Type amc up in a terminal");
    expect(message).toContain("Without a terminal, run: export AMC_VAULT_PASSPHRASE=");
    expect(message).not.toContain("amc-kept-fixture");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
    expect(seam.asked).toEqual([]);
  } finally { process.stdin.isTTY = tty; }
});

it.each([
  ["first", "default", 0, "Nothing waits", "AMC has not measured this agent yet.", "Measure now: amc run --score-only"],
  ["unverified", "desk", 1, "1 request from desk waits", "The saved measurement does not pass its check", "Measure now: amc --agent desk run --score-only"],
  ["unpinned", "default", 2, "2 requests wait", "nobody has confirmed the key", "Confirm the key: amc trust pin-monitor"],
  ["little", "desk", 2, "2 requests from desk wait", "it has seen too little work for a level", "Measure now: amc --agent desk run --score-only"],
  ["ready", "default", 1, "1 request waits", "This agent is at level 3.0 of 5. Skills is its weakest area.", "Make it better: amc improve"]
] as const)("amc up gives pending requests and the Score card's first step for %s", async (kind, agentId, count, requests, sentence, command) => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-up-score-")));
  roots.push(workspace);
  mkdirSync(join(workspace, ".amc"));
  vi.stubEnv("AMC_AGENT_ID", undefined);
  const reports = await import("../src/diagnostic/runReportResolution.js");
  const monitor = await import("../src/trust/monitorPin.js");
  const approvals = await import("../src/approvals/approvalInbox.js");
  vi.spyOn(reports, "latestRunSummary").mockReturnValue(null);
  const report = { ts: 1, evidenceCoverage: 1, evidenceReadiness: { claimEligible: kind === "ready" },
    layerScores: [{ layerName: "Rules", avgFinalLevel: 4 }, { layerName: "Skills", avgFinalLevel: 2 }] };
  vi.spyOn(reports, "latestDisplayRun").mockReturnValue(kind === "first" ? null : { verified: kind !== "unverified",
    report: report as import("../src/types.js").DiagnosticReport });
  vi.spyOn(monitor, "monitorPinStatus").mockReturnValue({ pinned: kind !== "unpinned" } as import("../src/trust/monitorPin.js").MonitorPinStatus);
  const inbox = vi.spyOn(approvals, "listApprovalInbox").mockReturnValue(Array.from({ length: count }, () => ({ status: "PENDING" } as import("../src/approvals/approvalInbox.js").ApprovalInboxItem)));
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(text => { lines.push(String(text)); return true; });
  const state = { pid: process.pid, startedTs: Date.now(), host: "127.0.0.1", currentAgent: agentId,
    apiPort: 51327, gatewayPort: 0, proxyPort: 0, dashboardPort: 0, logFile: "", vaultUnlocked: true, untrustedConfig: false };
  await printUpSummary(workspace, state, true, false);
  expect(inbox).toHaveBeenCalledWith(expect.objectContaining({ workspace, agentId, status: "PENDING" }));
  expect(lines[0]).toBe(`${requests} for your yes.\n`);
  expect(lines[1]).toContain(sentence);
  expect(lines[1]?.startsWith("desk: ")).toBe(agentId === "desk");
  expect(lines[1]?.trim()).toMatch(new RegExp(command + "$"));
  expect(lines.join("")).not.toContain("--agent default");
  if (kind === "first") {
    lines.length = 0;
    expect(await printUpSummary(workspace, state, false, false, true)).toBe(false);
    expect(lines.join("")).not.toContain("Measure now");
    expect(lines.join("")).toContain("Nothing waits for your yes.");
  }
});
