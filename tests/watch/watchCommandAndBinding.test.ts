import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { snapshot } from "../../src/adapters/hookProviders/installFiles.js";
import { boundConfig, checkBinding, folderIdentity, hookPublication, signedBinding, verifyInstalledFile } from "../../src/adapters/hookProviders/watchBinding.js";
import { runWatchCommand } from "../../src/adapters/watchCommand.js";
import { listenerProof } from "../../src/setup/openPrivately.js";
import { ensureAdminToken, writeStudioState } from "../../src/studio/studioState.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { setStdinTTY } from "../helpers/reasoningMemoryFixture.js";

const LOADED_MS = 120_000;
const cwd = process.cwd();
const stdin = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const stdout = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
// The person at the terminal: what the command asked, and what is typed next.
const terminal = vi.hoisted(() => ({ asked: [] as string[], answers: [] as string[], open: 0 }));
vi.mock("node:readline/promises", () => ({ createInterface: () => {
  terminal.open++;
  return { question: async (text: string) => { terminal.asked.push(text); return terminal.answers.shift() ?? ""; }, close: () => { terminal.open--; } };
} }));
let root: string, workspace: string, programDir: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "watch-review-")));
  workspace = join(root, "workspace");
  programDir = join(root, "program");
  for (const dir of [workspace, programDir]) mkdirSync(dir, { mode: 0o700 });
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  clearAgentMarkersForTest();
  process.chdir(programDir);
});
afterEach(() => {
  process.chdir(cwd);
  if (stdin) Object.defineProperty(process.stdin, "isTTY", stdin);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  if (stdout) Object.defineProperty(process.stdout, "isTTY", stdout);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  lockVault(workspace);
  rmSync(root, { recursive: true, force: true });
});

/** A listener that proves itself as the Studio of this workspace, as the real one does on /healthz. */
async function openStudio() {
  const token = ensureAdminToken(workspace);
  const server = createServer((req, res) => {
    const nonce = req.headers["x-amc-challenge"];
    if (req.url !== "/healthz" || typeof nonce !== "string") return res.writeHead(404).end();
    res.setHeader("x-amc-listener", listenerProof(token, nonce, process.pid, req.socket.localPort!));
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const { port } = address;
  writeStudioState(workspace, { pid: process.pid, startedTs: Date.now(), apiPort: port, gatewayPort: 0,
    proxyPort: 0, dashboardPort: 0, host: "127.0.0.1", currentAgent: "default", vaultUnlocked: true, untrustedConfig: false, logFile: "" });
  return { token, port, close: () => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  }) };
}

test("watch previews a seven-day installation only against the verified Studio and never applies it through a pipe", async () => {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const opts = { provider: "codex", dryRun: true, json: true };
  for (const invalid of [{ ttl: "1h" }, { rpm: "10" }, { bridgeUrl: "http://localhost" }])
    await expect(runWatchCommand(workspace, { ...opts, ...invalid }, false)).rejects.toThrow("seven-day pass");
  await expect(runWatchCommand(workspace, opts, false)).rejects.toThrow("Open AMC in this workspace first.");
  const { token, port, close } = await openStudio();
  try {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await runWatchCommand(workspace, opts, false);
    const preview = String(output.mock.calls[0]?.[0]);
    expect(preview.includes(token)).toBe(false);
    const config = join(programDir, ".codex", "hooks.json");
    expect(JSON.parse(preview)).toMatchObject({ programDir, workspace, op: "install", provider: "codex", mode: "observe",
      agentId: "default", bridgeBase: "http://127.0.0.1:" + port, files: expect.arrayContaining([expect.objectContaining({ path: config })]) });
    setStdinTTY(false);
    await expect(runWatchCommand(workspace, { ...opts, dryRun: false, agent: "default", ttl: "7d", rpm: "120" }, false))
      .rejects.toThrow("Review these files in a terminal.");
    expect(existsSync(config)).toBe(false);
    expect(existsSync(join(workspace, ".amc/hooks/codex.lease"))).toBe(false);
  } finally { await close(); }
}, LOADED_MS);

test("only the word yes installs the hooks, and a confirmed removal gives the program its own settings back", async () => {
  vi.stubEnv("AMC_NO_SIGN", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const config = join(programDir, ".claude/settings.local.json"), manifest = join(workspace, ".amc/hooks/claude-code.json");
  const opts = { provider: "claude-code", dryRun: false, json: true };
  const own = '{ "permissions": { "allow": [] } }\n';
  mkdirSync(join(programDir, ".claude"), { mode: 0o700 });
  writeFileSync(config, own, { mode: 0o600 });
  const { close } = await openStudio();
  const printed: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { printed.push(String(chunk)); return true; });
  const last = () => JSON.parse(printed.at(-1)!) as Record<string, unknown>;
  setStdinTTY(true);
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  try {
    // Codex keeps one hooks file, so a file of the program's own is left alone and nothing is asked.
    mkdirSync(join(programDir, ".codex"), { mode: 0o700 });
    writeFileSync(join(programDir, ".codex/hooks.json"), "{}", { mode: 0o600 });
    await expect(runWatchCommand(workspace, { ...opts, provider: "codex" }, false)).rejects.toThrow("AMC does not merge Codex hooks");
    expect(terminal.asked).toEqual([]);

    lockVault(workspace); // the command opens the vault with the operator's passphrase
    terminal.answers.push("y");
    await runWatchCommand(workspace, opts, false);
    expect(terminal.asked).toEqual(["Make these changes? Type yes to continue. "]);
    expect(readFileSync(config, "utf8")).toBe(own);
    expect(existsSync(manifest)).toBe(false);
    expect(signedBinding(workspace, "claude-code")).toBeNull();
    expect(boundConfig(workspace, "claude-code", ".claude/settings.local.json")).toBe(join(workspace, ".claude/settings.local.json"));

    terminal.answers.push(" yes ");
    await runWatchCommand(workspace, opts, false);
    expect(last()).toMatchObject({ provider: "claude-code", mode: "observe", agentId: "default", installed: true });
    expect(readFileSync(config, "utf8")).not.toBe(own);
    expect(signedBinding(workspace, "claude-code")).toMatchObject({ workspace, programDir });
    expect(boundConfig(workspace, "claude-code", ".claude/settings.local.json")).toBe(config);

    const signed = readFileSync(manifest, "utf8");
    writeFileSync(manifest, signed.replace(folderIdentity(programDir), folderIdentity(workspace)), { mode: 0o600 });
    expect(() => signedBinding(workspace, "claude-code")).toThrow("Check the signed installation.");
    expect(boundConfig(workspace, "claude-code", ".claude/settings.local.json")).toBe(join(workspace, ".claude/settings.local.json"));
    writeFileSync(manifest, signed, { mode: 0o600 });

    terminal.answers.push("yes");
    await runWatchCommand(workspace, opts, true);
    expect(last()).toMatchObject({ provider: "claude-code", installed: false, manualRepair: false });
    expect(readFileSync(config, "utf8")).toBe(own);
    expect(existsSync(manifest)).toBe(false);
    expect(terminal).toMatchObject({ answers: [], open: 0 });
  } finally { await close(); }
}, LOADED_MS);

test("forwarding is confined to the reviewed folder and rollback preserves edits by another program", () => {
  const binding = { workspace, programDir, workspaceId: folderIdentity(workspace), programId: folderIdentity(programDir),
    backupId: randomUUID(), backupSha256: sha256Hex("backup"), ignoreSha256: sha256Hex("ignore") };
  const child = join(programDir, "child");
  mkdirSync(child);
  process.chdir(child);
  expect(() => checkBinding(workspace, binding, true)).not.toThrow();
  process.chdir(workspace);
  expect(() => checkBinding(workspace, binding, true)).toThrow("Open the program in the folder AMC watches.");
  expect(() => checkBinding(workspace, { ...binding, programId: "old" })).toThrow("The folder changed.");
  const file = join(programDir, "settings.json");
  const put = (content: string) => writeFileSync(file, content, { mode: 0o600 });
  put("original");
  const before = snapshot(file);
  const publication = hookPublication({ binding, rotate: false, beforeWrite() {} });
  publication.write(file, () => put("installed"));
  expect(() => verifyInstalledFile(file, sha256Hex("installed"))).not.toThrow();
  publication.undo(file, before);
  expect(readFileSync(file, "utf8")).toBe("original");
  publication.write(file, () => put("installed"));
  put("edited");
  expect(() => verifyInstalledFile(file, sha256Hex("installed"))).toThrow("The settings changed.");
  publication.undo(file, before);
  expect(readFileSync(file, "utf8")).toBe("edited");
  chmodSync(file, 0o666);
  expect(() => verifyInstalledFile(file, sha256Hex("edited"))).toThrow("The settings changed.");
});
