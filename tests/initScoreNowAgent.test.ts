import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";

/**
 * The "score now" step of `amc init` (a terminal only) scores the workspace's current agent when no agent is named,
 * the same agent the first-run writers stamp, and an agent named with --agent still wins.
 */
const prompt = vi.hoisted(() => vi.fn(async () => ({ runNow: true })));
vi.mock("inquirer", () => ({ default: { prompt } }));

const previous = { cwd: process.cwd(), argv: process.argv, exitCode: process.exitCode,
  isTTY: Object.getOwnPropertyDescriptor(process.stdin, "isTTY") };
const roots: string[] = [];

afterEach(() => {
  process.chdir(previous.cwd);
  process.argv = previous.argv;
  process.exitCode = previous.exitCode;
  if (previous.isTTY) Object.defineProperty(process.stdin, "isTTY", previous.isTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scoredAgents(workspace: string): string[] {
  const agents = join(workspace, ".amc", "agents");
  if (!existsSync(agents)) return [];
  return readdirSync(agents).filter((id) => {
    const runs = join(agents, id, "runs");
    return existsSync(runs) && readdirSync(runs).some((name) => name.endsWith(".json"));
  }).sort();
}

async function initWithScoreNow(args: string[]): Promise<string> {
  const workspace = mkdtempSync(join(tmpdir(), "amc-init-score-now-"));
  roots.push(workspace);
  process.chdir(workspace);
  vi.stubEnv("HOME", workspace);
  vi.stubEnv("AMC_HOME", join(workspace, "amc-home"));
  vi.stubEnv("AMC_NO_AUTO_REBUILD", "1");
  vi.stubEnv("NO_COLOR", "1");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-init-score-now-passphrase");
  vi.stubEnv("AMC_AGENT_ID", "alpha");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  const fatal = await import("../src/runtime/fatalDiagnostic.js");
  vi.spyOn(fatal, "installFatalHandlers").mockImplementation(() => {});
  process.argv = [process.execPath, fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args];
  // cli.ts starts Commander when imported. Await the real parse, including the async init action.
  const parse = vi.spyOn(Command.prototype, "parseAsync");
  await import("../src/cli.js");
  await parse.mock.results[0]!.value;
  expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ name: "runNow" })]);
  return workspace;
}

test("with no agent named, the score-now step of init scores the workspace's current agent", async () => {
  expect(scoredAgents(await initWithScoreNow(["init"]))).toEqual(["alpha"]);
}, 300_000);

test("an agent named with --agent still wins in the score-now step of init", async () => {
  expect(scoredAgents(await initWithScoreNow(["--agent", "beta", "init"]))).toEqual(["beta"]);
}, 300_000);
