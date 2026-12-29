/**
 * A person types a command in a folder whose keys are closed. AMC asks for them, and then the command does its work. The
 * built command in a real terminal, in a folder that bare `amc` made and in one with a passphrase of the person's own.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { legalHoldRegistryRoot } from "../src/residency/legalHoldRegistry.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { setUpFolder } from "./helpers/askFolder.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const driver = fileURLToPath(new URL("./fixtures/nativeInteractiveTasksPty.py", import.meta.url));
const OWN = "a-passphrase-of-this-person";
/** Only the beginning of the question: a narrow terminal breaks it in the middle of a word. */
const QUESTION = { bare: "signs with the keys of this folder", own: "signs with the vault keys" };
type Kind = keyof typeof QUESTION;
let root = "";
const folder = (kind: Kind): string => join(root, kind);

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-keys-terminal-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  setUpFolder(folder("bare"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", OWN);
  initWorkspace({ workspacePath: folder("own"), trustBoundaryMode: "isolated", startingRules: true });
  vi.unstubAllEnvs();
}, 60_000);
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

/** The person's own shell: neither of the two variables for the passphrase, and no agent around it. */
const shell = (more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...process.env, ...Object.fromEntries(AGENT_ENV_MARKERS.map(marker => [marker, ""])),
  AMC_VAULT_PASSPHRASE: "", AMC_VAULT_PASSPHRASE_FILE: "", AMC_VAULT_REMEMBER: "0", NO_COLOR: "1", FORCE_COLOR: "0", TERM: "dumb", ...more });

async function typed(kind: Kind, words: string, actions: { waitFor: string; send?: string }[], more?: NodeJS.ProcessEnv): Promise<{ code: number; output: string }> {
  const cwd = folder(kind), env = shell(more), child = spawn("python3", [driver], { cwd, env, stdio: "pipe", shell: false });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
  child.stdin.end(JSON.stringify({ cwd, command: [process.execPath, cli, ...words.split(" ")], env, actions, waitSeconds: 60 }));
  await new Promise(done => child.once("close", done));
  const result = JSON.parse(stdout) as { code: number; output: string; failure: string | null };
  if (result.failure) throw new Error(`${result.failure}\n${result.output}`);
  return { code: result.code, output: result.output.replaceAll(/\s+/g, " ") };
}

test("nobody is asked without a terminal or under an agent, and nothing is opened", async () => {
  for (const words of ["badge", "legal-hold --init"]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...words.split(" ")], { cwd: folder("bare"), encoding: "utf8", input: "y\n", env: shell() });
    expect(status).toBe(1);
    expect(`${stdout}${stderr}`).not.toContain(QUESTION.bare);
    const { code, output } = await typed("bare", words, [], { CLAUDECODE: "1" });
    expect(code).toBe(1);
    expect(output).not.toContain(QUESTION.bare);
  }
}, 120_000);

test("a no signs nothing and ends the command", async () => {
  const register = legalHoldRegistryRoot(folder("bare")), files = (): unknown => existsSync(register) && readdirSync(register, { recursive: true }), before = files();
  const { code, output } = await typed("bare", "legal-hold --init", [{ waitFor: QUESTION.bare, send: "n\r" }]);
  expect(code).toBe(1);
  expect(output).toContain("Nothing changed. AMC signed nothing, because you answered no. To go on, type amc legal-hold again and answer y.");
  expect(files()).toEqual(before);
}, 120_000);

test("without an answer a measurement goes on unsigned and says so", async () => {
  const { code, output } = await typed("own", "run --score-only", [{ waitFor: QUESTION.own, send: "\r" }]);
  expect(code).toBe(0);
  expect(output).toContain("AMC measured but could not sign the result, because the keys of this folder are locked.");
}, 120_000);

test.each([
  ["badge", "bare", "maturity=no level yet"],
  ["badge", "own", "maturity=no level yet"],
  ["legal-hold --init", "own", "Legal hold registry ready"],
  ["budgets reset --agent default --accept-unknown", "bare", "Accepted: model requests"],
  ["explain AMC-1.1 --not-applicable elsewhere", "own", "is marked as not applying to default"],
  ["quickscore --auto", "bare", "Self-reported"],
  ["sandbox downloads empty", "own", "download"],
  ["run --score-only", "own", "Lifecycle artifact"]
] as const)("amc %s in a folder of the kind %s asks for the keys and then does its work", async (words, kind, done) => {
  const { output } = await typed(kind, words, [{ waitFor: QUESTION[kind], send: `${kind === "bare" ? "y" : OWN}\r` }, { waitFor: done }]);
  expect(output).not.toMatch(/Vault locked|are locked|again and answer|amc vault unlock/);
}, 120_000);
