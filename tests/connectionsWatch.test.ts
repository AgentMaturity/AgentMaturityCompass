import { execFileSync } from "node:child_process";
import { Command } from "commander";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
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
