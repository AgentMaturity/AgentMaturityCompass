import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import inquirer from "inquirer";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { runBootstrap } from "../src/bootstrap/bootstrap.js";
import { defaultBudgets, loadBudgetsConfig } from "../src/budgets/budgets.js";
import { startingBudgets } from "../src/budgets/startingBudgets.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { runQuickSetup } from "../src/setup/quickSetup.js";
import { runStudioForeground } from "../src/studio/studioSupervisor.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { sha256Hex } from "../src/utils/hash.js";
import { ContinuousMonitor } from "../src/watch/continuousMonitor.js";
import { initWorkspace, quickstartWizard } from "../src/workspace.js";
import { hostWorkspaceCreateCli } from "../src/workspaces/hostCli.js";
import { createHostUser, initHostDb } from "../src/workspaces/hostDb.js";
import { WorkspaceManager } from "../src/workspaces/workspaceManager.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { agentCall, OWNER_ONE, OWNER_TWO, sentMessages, switchOn } from "./helpers/agentCall.js";
import { hostFixtureLogin } from "./helpers/ownerFactor.js";

/** The rules a workspace starts with (src/setup/startingRules.ts), whichever way it was made. */
const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** The installed command in this folder, with the test's own home and passphrase; answers the folder. */
function command(folder: string, args: readonly string[]): string {
  const run = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], { cwd: folder, encoding: "utf8",
    env: { ...process.env, AMC_VAULT_REMEMBER: "0", AMC_BOOTSTRAP_OWNER_USERNAME: "first-owner", AMC_BOOTSTRAP_OWNER_PASSWORD: "first-owner-password" } });
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  return folder;
}

describe("amc init --coding and --regulated sign what they always signed", () => {
  // The digests of the three files as commit cca8ffe2e wrote them, before the starting rules had a place of their own.
  // The coding tool list has ls, glob and grep since; tests/workingRules.test.ts holds the list before that, row by row. Both lists close
  // nine more usual names of secret files since (src/toolhub/closedPaths.ts) and hold skill.load.
  // AMC refuses to write a key into a file, and the coding list has commands in the background, the to-do list, the plan and the questions of the AI.
  // Commands open none of the secret files, and in a coding folder the ones that only look run without a question. A coding folder begins with helpers too.
  it.each([
    ["coding", { "tools.yaml": "d27b877eac4487639578967f084d108cfba59926a31163522b0abdc6655008e3",
      "action-policy.yaml": "65ad938c8614d1e6a0ed21cc5bc5bac7f4ecc3557d83f55532c724755d7ff80d",
      "approval-policy.yaml": "c0dc1c25be964d9726e1887ffa8522ea135f62b5abc163e816c85f6a57c98134" }],
    ["regulated", { "tools.yaml": "65bb8498698a7d1d30c3f433e483a14b7623571c80ad7529e4baada9d06b4814",
      "action-policy.yaml": "9c8c51f1a6162459d67eb349abbbc3ac7e1253eea1ae7975a41bd4b2c87fa104",
      "approval-policy.yaml": "93ef1da8d337a78d448e44917146604909da4b5b6c518f2a6a7a230fac6b2a97" }],
  ])("--%s, byte for byte", (kind, files) => {
    const dir = command(tempDir(`amc-start-${kind}-`), ["init", `--${kind}`]);
    for (const [name, digest] of Object.entries(files)) expect(sha256Hex(readFileSync(join(dir, ".amc", name))), name).toBe(digest);
    expect(loadBudgetsConfig(dir), "the regulated start keeps the careful numbers").toEqual(kind === "coding" ? startingBudgets() : defaultBudgets());
  }, 90_000);
});

/** Every way AMC makes a workspace for a person. Each entry makes one in an empty folder, or below it, and names it. */
const host = (folder: string): string => { initHostDb(folder); createHostUser({ hostDir: folder, username: "admin", password: "admin-pass-123", isHostAdmin: true }); return folder; };
const SETUP_PATHS: readonly (readonly [string, (folder: string) => Promise<string> | string])[] = [
  ["amc init", (folder) => command(folder, ["init"])],
  ["amc init --minimal, as the Mac and Windows apps call it", (folder) => command(folder, ["init", "--minimal"])],
  ["amc quickstart --minimal", (folder) => command(folder, ["quickstart", "--minimal"])],
  ["the first command in an empty folder", (folder) => command(folder, ["run", "--score-only"])],
  ["amc quickstart", async (folder) => {
    vi.spyOn(inquirer, "prompt").mockResolvedValue({ agentName: "Agent", role: "assistant", domain: "general", primaryTasks: "help", stakeholders: "users",
      riskTier: "med", channels: "cli", tools: "filesystem", provider: "OpenAI" });
    await quickstartWizard(folder);
    return folder;
  }],
  ["amc setup", async (folder) => { await runQuickSetup({ cwd: folder, provider: "openai", auto: true, logger: { log: () => {} } }); return folder; }],
  ["Studio's own start", async (folder) => {
    await (await runStudioForeground({ workspace: folder, apiPort: 0, gatewayPort: 0, proxyPort: 0, dashboardPort: 0, metricsPort: 0 })).stop();
    return folder;
  }],
  ["amc bootstrap, as a container starts", async (folder) => {
    await runBootstrap({ workspace: folder, vaultPassphrase: process.env.AMC_VAULT_PASSPHRASE!, ownerUsername: "owner", ownerPassword: "first-owner-password", lanMode: false,
      bind: "127.0.0.1", studioPort: 0, allowedCidrs: [], enableNotary: false, notaryBaseUrl: "http://127.0.0.1:1", notaryRequiredAttestation: "SOFTWARE", notaryAuthSecret: null });
    return folder;
  }],
  ["amc monitor start", async (folder) => {
    const monitor = new ContinuousMonitor({ workspace: folder, agentId: "default", enableWebhooks: false });
    await monitor.start();
    await monitor.stop();
    return folder;
  }],
  ["amc host workspace create", (folder) => hostWorkspaceCreateCli({ hostDir: host(folder), workspaceId: "team-a", name: "Team A" })],
  ["the first workspace of a host", (folder) => new WorkspaceManager({ workspaceDir: folder }).workspaceDir("default")],
  ["a new workspace in the browser of a host", async (folder) => {
    const router = await startWorkspaceRouter({ hostDir: host(folder), host: "127.0.0.1", port: 0, defaultWorkspaceId: "other" });
    try {
      const post = (path: string, body: unknown, cookie = "") => fetch(`http://127.0.0.1:${router.port}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
      const login = await post("/host/api/login", { username: "admin", password: "admin-pass-123", ...hostFixtureLogin(folder) });
      const made = await post("/host/api/workspaces", { workspaceId: "team-b", name: "Team B" }, login.headers.getSetCookie()[0]!.split(";")[0]!);
      expect(made.status, await made.text()).toBeLessThan(300);
    } finally { await router.close(); }
    return hostWorkspaceDir(folder, "team-b");
  }],
];

describe("a new workspace starts with rules under which a yes works", () => {
  it.each(SETUP_PATHS)("%s", async (_name, make) => {
    const dir = realpathSync(await make(tempDir("amc-start-")));
    expect(loadVerifiedToolsConfigSnapshot(dir).config?.tools.allowedTools.map((tool) => tool.name)).toEqual(["fs.read", "fs.write", "fs.edit", "ls", "glob", "grep", "todo", "plan", "plan_exit", "ask_user", "amc_look", "skill.load", "delegate"]);
    expect(loadBudgetsConfig(dir), "a long task gets through").toEqual(startingBudgets());
    switchOn(dir, ["test.send"]);
    // The first score run cannot verify, because nobody pinned the recorder's key yet. A yes has to work after it too.
    const run = await runDiagnostic({ workspace: dir, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
    expect(run).toMatchObject({ verificationPassed: false, ledgerUnpinnedOnly: true });

    const change = await agentCall({ workspace: dir, tool: "fs.write", args: { path: "letter.txt", content: "Dear Ana\n" }, voters: [OWNER_ONE] });
    expect(change).toMatchObject({ outcome: "OK", asked: ["fs.write"] });
    expect(readFileSync(join(dir, "letter.txt"), "utf8")).toBe("Dear Ana\n");

    const send = await agentCall({ workspace: dir, tool: "test.send", args: { text: "one yes" }, voters: [OWNER_ONE] });
    expect(send.asked).toEqual(["test.send"]);
    expect(sentMessages(dir)).toEqual([]);
  }, 180_000);
});

/** Product code that makes a workspace without the starting rules, and why that is right. */
const WITHOUT_STARTING_RULES: Readonly<Record<string, string>> = {
  "src/setup/starterProfiles.ts": "amc init --coding and --regulated sign their own rules right after it",
  "src/demo/demoRun.ts": "the demonstration works in a folder of its own that it throws away",
  "src/persistence/postgres/postgresMigration.ts": "an empty copy that a migration compares with; no agent runs in it",
  "src/workspace.ts": "the function itself",
  "src/workspaceInitializationAsync.ts": "switches them on for every caller, then passes them on",
  "src/workspaceColdOrgPrerequisites.ts": "passes on what it was given",
};

describe("no way around the starting rules", () => {
  it("every product call that makes a workspace asks for them, or is named here with a reason", () => {
    const calls = globSync("src/**/*.ts").flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(/\binit(?:ialize)?Workspace\(([^]*?)\)/g)].map((match) => ({ file, asks: match[1]!.includes("startingRules: true") }));
    });
    expect(calls.filter((call) => call.asks).length).toBeGreaterThanOrEqual(7);
    expect([...new Set(calls.filter((call) => !call.asks).map((call) => call.file))].sort()).toEqual(Object.keys(WITHOUT_STARTING_RULES).sort());
  });

  // The first nine ways work on the folder itself, so a person can run them again in a workspace that is there already.
  it.each(SETUP_PATHS.slice(0, 9))("%s leaves the rules of an existing workspace as they are", async (_name, make) => {
    const dir = tempDir("amc-start-again-");
    initWorkspace({ workspacePath: dir });
    const rules = () => Object.fromEntries(["tools.yaml", "action-policy.yaml", "approval-policy.yaml", "budgets.yaml", "firewall/policy.json"].flatMap((name) => [name, `${name}.sig`])
      .map((name) => [name, existsSync(join(dir, ".amc", name)) ? sha256Hex(readFileSync(join(dir, ".amc", name))) : null]));
    const before = rules();
    expect(before).toMatchObject({ "firewall/policy.json": null, "approval-policy.yaml": null });
    await make(dir);
    const after = rules();
    // Studio and a container sign the default approval rules when there are none, as they always did.
    expect({ ...after, "approval-policy.yaml": null, "approval-policy.yaml.sig": null }).toEqual(before);
  }, 120_000);
});

describe("what the starting rules keep closed", () => {
  it("reads inside the folder on its own, and never a file that usually holds secrets, whatever a person says", async () => {
    const dir = tempDir("amc-start-limits-"), outside = tempDir("amc-start-outside-");
    initWorkspace({ workspacePath: dir, startingRules: true });
    const call = (tool: string, args: Record<string, unknown>) => agentCall({ workspace: dir, tool, args, voters: [OWNER_ONE, OWNER_TWO] });
    mkdirSync(join(dir, "app", ".ssh"), { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "plain notes\n");
    writeFileSync(join(outside, "other.txt"), "outside-secret\n");
    symlinkSync(outside, join(dir, "way-out"));
    const secrets = [".env", "app/.env.local", "app/server.pem", "app/.ssh/config", "app/id_rsa"];
    for (const name of secrets) writeFileSync(join(dir, name), "folder-secret\n");

    expect(await call("fs.read", { path: "notes.txt" })).toMatchObject({ outcome: "OK", asked: [], content: expect.stringContaining("plain notes") });
    expect(await call("ls", { path: "." })).toMatchObject({ outcome: "OK", asked: [] });
    // The search itself runs in a built worker (tests/searchTools.test.ts). Here it matters that nobody is asked first.
    expect((await call("glob", { pattern: "**/*.txt" })).asked).toEqual([]);
    // On a disk that does not tell capital letters apart, `.ENV` opens `.env`.
    for (const path of [...secrets, ".ENV", "app/Server.PEM", "../amc-start-outside/other.txt", join(outside, "other.txt"), "way-out/other.txt"]) {
      const read = await call("fs.read", { path });
      expect(read.content, path).not.toMatch(/folder-secret|outside-secret/);
      expect(read.outcome, path).not.toBe("OK");
      expect(read.asked, path).toEqual([]);
    }
    for (const path of [".env", "app/new.pem", "way-out/new.txt", ".amc/tools.yaml"]) {
      const before = existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null;
      expect((await call("fs.write", { path, content: "changed\n" })).outcome, path).not.toBe("OK");
      expect(existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null, path).toBe(before);
    }
    // None of these is offered: a shell, a search that opens every file, the network.
    for (const [tool, args] of [["bash", { command: "cat .env" }], ["grep", { pattern: "secret" }], ["http.fetch", { url: "http://127.0.0.1:1/" }]] as const) {
      const refused = await call(tool, args);
      expect(refused.content, tool).not.toContain("folder-secret");
      expect(refused.outcome, tool).not.toBe("OK");
    }
  }, 180_000);
});
