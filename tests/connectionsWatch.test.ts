import { execFileSync } from "node:child_process";
import { Command } from "commander";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { registerHookIntegrationCommands } from "../src/adapters/hookIntegrationCli.js";
import { hookCommand, liveWorkspace, planWatch } from "../src/adapters/watchChange.js";
import { initWorkspace } from "../src/workspace.js";
import { getHookIntegrationStatus } from "../src/adapters/hookIntegration.js";
import { randomUUID } from "node:crypto";
import { writeStudioState } from "../src/studio/studioState.js";

const studio = vi.hoisted(() => ({ base: "" }));
vi.mock("../src/setup/openPrivately.js", async original => ({ ...(await original<object>()),
  verifiedStudio: () => Promise.resolve(studio.base ? { base: studio.base, links: true } : null) }));

test("a printed install line parses with AMC's hook options and refuses offline Studio", async () => {
  const program = new Command().exitOverride();
  registerHookIntegrationCommands(program.command("connect"), () => "default");
  const line = hookCommand("/some folder/it's here", "codex", "observe", "default");
  expect(line).toContain("--workspace '/some folder/it'\\''s here'");
  const words = execFileSync("/bin/sh", ["-c", 'set -- ' + line + '; printf "%s\\n" "$@"'], {encoding:"utf8"}).trimEnd().split("\n");
  expect(words.shift()).toBe("amc");
  expect(words.at(-1)).toBe("/some folder/it's here");
  await expect(program.parseAsync(words, { from: "user" })).rejects.toThrow(/folder|Studio|AMC/);
});

test("only the AMC that proved itself at the saved address counts as running", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),"watch-live-")));
  mkdirSync(join(workspace, ".amc"));
  writeStudioState(workspace, { pid: process.pid, startedTs: 1, apiPort: 45678, gatewayPort: 1, proxyPort: 2, dashboardPort: 3,
    host: "127.0.0.1", currentAgent: "default", vaultUnlocked: true, untrustedConfig: false, logFile: "" });
  studio.base = "http://127.0.0.1:45678";
  await expect(liveWorkspace(workspace)).resolves.toBe(studio.base);
  for (const other of ["http://127.0.0.1:45679", ""]) {
    studio.base = other;
    await expect(liveWorkspace(workspace)).rejects.toThrow("Open AMC directly on this computer");
  }
});

test.each(["codex","claude-code"] as const)("review binds both roots, rotates and restores %s", async provider => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"watch-review-")));
  const workspace = join(root, "AMC's workspace"), programDir = join(root,"program");
  mkdirSync(programDir);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const file = join(programDir, ".claude", "settings.local.json"), original = '{  "env": {} }';
  mkdirSync(join(programDir, ".claude"));
  writeFileSync(file, original);
  const prepare = (op: "install" | "remove" | "renew") => planWatch(workspace,
    { op, provider, programDir, agentId: "default", mode: "observe" }, "http://127.0.0.1:45678", randomUUID());
  const stale = prepare("install");
  renameSync(programDir, programDir + "-old");
  mkdirSync(programDir);
  await expect(stale.publish(() => {})).rejects.toThrow(/changed/);
  renameSync(programDir, programDir + "-new");
  renameSync(programDir + "-old", programDir);
  const link = prepare("install");
  renameSync(programDir, programDir + "-physical");
  symlinkSync(programDir + "-physical", programDir);
  await expect(link.publish(() => {})).rejects.toThrow(/changed/);
  renameSync(programDir, programDir + "-link");
  renameSync(programDir + "-physical", programDir);
  if (provider === "claude-code") {
    const edited = prepare("install");
    writeFileSync(file, "{}");
    await expect(edited.publish(() => {})).rejects.toThrow(/changed/);
    expect(readFileSync(file, "utf8")).toBe("{}");
    writeFileSync(file, original);
  }
  const install = prepare("install");
  await install.publish(() => {});
  const status = () => getHookIntegrationStatus({workspace, provider});
  expect(status().state).toBe("installed");
  const before = status().leaseId;
  await prepare("renew").publish(() => {});
  expect(status().leaseId).not.toBe(before);
  await prepare("remove").publish(() => {});
  expect(readFileSync(file,"utf8")).toBe(original);
  expect(status().state).toBe("not-installed");
});

test("the last reviewed program restores the shared ignore file and both passes end", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "watch-shared-")));
  const workspace = join(root, "workspace"), programDir = join(root, "program");
  mkdirSync(programDir);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const ignore = join(workspace, ".gitignore");
  const original = "private/**";
  writeFileSync(ignore, original, { mode: 0o600 });
  const change = (provider: "codex" | "claude-code", op: "install" | "remove") =>
    planWatch(workspace, { provider, op, programDir, agentId: "default", mode: "observe" }, "http://127.0.0.1:45678", randomUUID());
  await change("claude-code", "install").publish(() => {});
  await change("codex", "install").publish(() => {});
  const hooks = join(workspace, ".amc", "hooks");
  const codexToken = join(hooks, "codex.lease");
  const own = readFileSync(codexToken);
  copyFileSync(join(hooks, "claude-code.lease"), codexToken);
  const status = () => getHookIntegrationStatus({ workspace, provider: "codex" });
  expect(status()).toMatchObject({ state: "invalid", leaseValid: false });
  writeFileSync(codexToken, own);
  renameSync(programDir, programDir + "-original");
  mkdirSync(programDir);
  mkdirSync(join(workspace, ".codex"));
  copyFileSync(join(programDir + "-original", ".codex", "hooks.json"), join(workspace, ".codex", "hooks.json"));
  expect(status()).toMatchObject({ state: "invalid", manifestValid: false });
  renameSync(programDir, programDir + "-replacement");
  renameSync(programDir + "-original", programDir);
  const { verifyLeaseToken } = await import("../src/leases/leaseVerifier.js");
  const { revokedLeaseIdSet } = await import("../src/leases/leaseStore.js");
  for (const provider of ["claude-code", "codex"] as const) {
    const path = join(workspace, ".amc", "hooks", provider + ".lease");
    const token = readFileSync(path, "utf8").trim();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const allowed = (routePath: string) => verifyLeaseToken({ workspace, token, routePath,
      requiredScope: "hook:observe", revokedLeaseIds: revokedLeaseIdSet(workspace) }).ok;
    expect(allowed("/hooks/aep/0.1/events")).toBe(true);
    expect(allowed("/hooks-other")).toBe(false);
    expect(allowed("/leases")).toBe(false);
    const removal = change(provider, "remove");
    expect(JSON.stringify(removal.display).includes(token)).toBe(false);
    await removal.publish(() => {});
    expect(allowed("/hooks/aep/0.1/events")).toBe(false);
    if (provider === "claude-code") expect(readFileSync(ignore, "utf8")).toContain(".amc/hooks/");
  }
  expect(readFileSync(ignore, "utf8")).toBe(original);
  expect(statSync(ignore).mode & 0o777).toBe(0o600);
});

test("the watch review resolves pasted paths before checking and binding the folder", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "watch-folder-")));
  const workspace = join(root, "AMC"), folder = join(root, "Clinic office");
  mkdirSync(folder);
  initWorkspace({workspacePath:workspace, trustBoundaryMode:"isolated"});
  vi.stubEnv("HOME", root);
  try {
    const review = (programDir:string) => planWatch(workspace,
      {op:"install",provider:"codex",programDir,agentId:"default",mode:"observe"}, "http://127.0.0.1:45678", randomUUID());
    for (const input of ["~/Clinic office", `'${folder}/'`, '"~/Clinic office/"']) {
      expect(review(input).display).toMatchObject({programDir:folder});
    }
    symlinkSync(folder, join(root, "alias"));
    for (const input of ["~", "~/", "~/alias", "~/./Clinic office", "~//Clinic office", "~/AMC/../Clinic office",
      "~/Clinic office//", "~/Clinic office\n", "Clinic office", "~other/Clinic office", '"~/Clinic office']) {
      expect(() => review(input)).toThrow();
    }
  } finally { vi.unstubAllEnvs(); }
});
