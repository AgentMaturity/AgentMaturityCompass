import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import inquirer from "inquirer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { chatAtTerminal, prepareFirstChat, registerAccountCommand } from "../../src/cli-account-commands.js";
import { registerBootstrapCommands } from "../../src/cli-bootstrap-commands.js";
import { registerCredentialsCommands } from "../../src/cli-credentials-commands.js";
import { peopleState } from "../../src/auth/firstPerson.js";
import { takeStartCode } from "../../src/auth/startCodes.js";
import { listenerProof } from "../../src/setup/openPrivately.js";
import { ensureAdminToken, readAdminToken, writeStudioState } from "../../src/studio/studioState.js";
import { monitorPinStatus } from "../../src/trust/monitorPin.js";
import { createLocalVaultPassphrase } from "../../src/vault/localPassphrase.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const LOADED_MS = 120_000;
vi.setConfig({ testTimeout: LOADED_MS });
let root: string, workspace: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "terminal-account-")));
  workspace = join(root, "AMC");
  clearAgentMarkersForTest();
  for (const name of ["CI", "GITHUB_ACTIONS", "AMC_BIND", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_VAULT_PASSPHRASE",
    "AMC_STUDIO_DESKTOP", "AMC_HOST_DIR", "AMC_REPL", "AMC_NO_SIGN", "AMC_TRUSTED_PROXY_HOPS"]) vi.stubEnv(name, undefined);
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
  vi.stubEnv("SSH_TTY", "remote");
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
});
afterEach(() => {
  vi.restoreAllMocks();
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function account() {
  const program = new Command();
  registerAccountCommand(program);
  return program.parseAsync(["account"], { from: "user" });
}

test("only the verified listener receives a local chat or account link, each for one use", async () => {
  createLocalVaultPassphrase(workspace, "amc-local-");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const tty = [process.stdin, process.stdout].map(stream => [stream, stream.isTTY] as const);
  const token = ensureAdminToken(workspace);
  let links = false;
  const server = createServer((req, res) => {
    res.setHeader("x-amc-listener", listenerProof(token, String(req.headers["x-amc-challenge"]), process.pid, req.socket.localPort!));
    if (links) res.setHeader("x-amc-links", "1");
    res.end();
  });
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { lines.push(String(chunk)); return true; });
  try {
    for (const [stream] of tty) stream.isTTY = true;
    vi.stubEnv("CI", "1");
    await expect(account()).rejects.toThrow("your own terminal");
    expect(await chatAtTerminal(workspace)).toBe(false);
    vi.stubEnv("CI", undefined);
    const start = vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ start: false });
    await account();
    expect(start).toHaveBeenCalledWith([expect.objectContaining({ name: "start", default: true })]);
    expect(lines.join(" ")).toContain("Nothing was started, and you have no account here yet.");
    start.mockRestore();
    expect(await chatAtTerminal(workspace)).toBe(false);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No listener");
    writeStudioState(workspace, { pid: process.pid, host: "127.0.0.1", apiPort: address.port, gatewayPort: 0,
      proxyPort: 0, dashboardPort: 0, startedTs: Date.now(), vaultUnlocked: true, untrustedConfig: false, currentAgent: "default", logFile: "" });
    expect(await chatAtTerminal(workspace)).toBe(false);
    await prepareFirstChat(workspace);
    expect(peopleState(workspace)).toBe("first");
    await expect(account()).rejects.toThrow("takes no link");
    expect(await chatAtTerminal(workspace)).toBe(false);
    expect(lines.some(line => line.includes("#start="))).toBe(false);
    links = true;
    vi.stubEnv("AMC_OPEN_CHAT", "1");
    expect(await chatAtTerminal(workspace)).toBe(true);
    const accept = (purpose: "chat" | "owner", page: string) => {
      const prefix = "http://127.0.0.1:" + address.port + "/console/" + page;
      const code = lines.slice().reverse().find(line => line.includes(prefix))?.split(prefix)[1]?.trim() ?? "";
      expect(takeStartCode(workspace, purpose, code)?.username).toBe("this-computer");
      expect(takeStartCode(workspace, purpose, code)).toBeNull();
    };
    accept("chat", "chat#start=");
    expect(lines.some(line => line.includes("Folder: ~/AMC"))).toBe(true);
    expect(lines.some(line => line.includes("opens no browser"))).toBe(true);
    const ask = vi.spyOn(inquirer, "prompt").mockResolvedValue({ answer: "" });
    await account();
    accept("owner", "login#owner=");
    expect(monitorPinStatus(workspace).pinned).toBe(false);
    ask.mockResolvedValue({ answer: "yes" });
    await account();
    expect(monitorPinStatus(workspace).pinned).toBe(true);
    vi.stubEnv("AMC_TRUSTED_PROXY_HOPS", "1");
    await expect(account()).rejects.toThrow("named owner");
  } finally {
    server.close();
    for (const [stream, value] of tty) stream.isTTY = value;
  }
});

test("rotation refuses an agent, replaces the credential and prints only its lifetime", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const rotate = (...args: string[]) => {
    const studio = new Command();
    registerBootstrapCommands(studio);
    return studio.parseAsync(["rotate-admin-token", ...args], { from: "user" });
  };
  await expect(rotate()).rejects.toThrow("initialized workspace");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomBytes(24).toString("hex"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const before = ensureAdminToken(workspace);
  vi.stubEnv("AMC_EVALUATED_AGENT", "fixture");
  await expect(rotate()).rejects.toThrow("Only a workspace operator");
  expect(readAdminToken(workspace) === before).toBe(true);
  vi.stubEnv("AMC_EVALUATED_AGENT", undefined);
  await rotate("--json");
  const after = readAdminToken(workspace);
  expect(before === after).toBe(false);
  const data = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { ok: boolean; issuedTs: number; expiresTs: number };
  expect(Object.keys(data).sort()).toEqual(["expiresTs", "issuedTs", "ok"]);
  expect(data.ok).toBe(true);
  expect(data.expiresTs - data.issuedTs).toBe(3_600_000);
  await rotate();
  expect(String(log.mock.calls.at(-1)?.[0]).startsWith("Replaced the local bootstrap token.")).toBe(true);
  const output = JSON.stringify(log.mock.calls);
  expect([before, after, readAdminToken(workspace)].some(value => output.includes(value))).toBe(false);
});

test("a search grant can be revoked without reading or printing the bearer", async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomBytes(24).toString("hex"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const secret = randomBytes(24).toString("hex");
  const io = { log: vi.fn(), error: vi.fn(), fail: vi.fn(), readSecret: vi.fn(async () => secret) };
  const bind = async (ref: string, ...options: string[]) => {
    const program = new Command();
    registerCredentialsCommands(program, io);
    await program.parseAsync(["credentials", "bind-search", ref, "--agent", "default", "--origin", "https://search.invalid", ...options], { from: "user" });
  };
  await bind("bad reference");
  expect(io.fail).toHaveBeenCalledOnce();
  expect(io.readSecret).not.toHaveBeenCalled();
  await bind("SEARCH_BEARER", "--json");
  expect(JSON.stringify(io.log.mock.calls).includes("web_search")).toBe(true);
  await bind("SEARCH_BEARER", "--revoke");
  expect(io.log).toHaveBeenCalledWith("The private search grant is absent.");
  expect(io.readSecret).toHaveBeenCalledOnce();
  expect(JSON.stringify([io.log.mock.calls, io.error.mock.calls]).includes(secret)).toBe(false);
});

test("the default credentials CLI reports a missing reference and returns failure without exiting", async () => {
  const previous = process.exitCode;
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const run = (ref: string) => {
    const cli = new Command();
    registerCredentialsCommands(cli);
    return cli.parseAsync(["credentials", "describe", ref, "--home", root, "--project-dir", root, "--json"], { from: "user" });
  };
  try {
    process.exitCode = 0;
    await run("UNSET_FIXTURE_REF");
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toMatchObject({ configured: false, ref: "UNSET_FIXTURE_REF" });
    await run("invalid reference");
    expect(error).toHaveBeenCalledOnce();
  } finally { process.exitCode = previous; }
});
