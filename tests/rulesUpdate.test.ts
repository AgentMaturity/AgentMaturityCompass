import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { governorOutcomes } from "../src/governor/yesOutcomes.js";
import { assertCommandAllowed, setMode } from "../src/mode/mode.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { rules } from "../src/setup/chat-commands/rules.js";
import { startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { beforeCommandUpdate, withCommandUpdates } from "../src/setup/updateNotice.js";
import { updateMark, updateMessage } from "../src/setup/updateProbe.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, signToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { listText, PASSWORD, press } from "./helpers/aiRules.js";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("inquirer", async importOriginal => {
  const original = await importOriginal<typeof import("inquirer")>();
  return { ...original, default: { ...original.default, createPromptModule: () => prompt } };
});

const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const terminal = (value: boolean): void => { Object.defineProperty(process.stdin, "isTTY", { configurable: true, value }); };
let dir: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "earlier-rules-test");
  terminal(false);
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-older-")));
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  vi.spyOn(process, "cwd").mockReturnValue(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  prompt.mockReset();
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const enable = (): void => { writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" }); };
const policy = (): string => readFileSync(join(dir, ".amc/action-policy.yaml"), "utf8");
const changedList = (): void => {
  const { tools } = defaultToolsConfig();
  initToolsConfig(dir, { tools: { ...tools, allowedTools: tools.allowedTools.filter(tool => tool.name !== "bash") } });
};
async function cli(...args: string[]): Promise<string> {
  process.exitCode = undefined;
  const out: string[] = [], say = (line: string): void => { out.push(line); };
  vi.spyOn(console, "log").mockImplementation(say);
  vi.spyOn(console, "error").mockImplementation(say);
  const program = new Command().exitOverride();
  registerRulesCommands(program);
  await program.parseAsync(["node", "amc", "rules", ...args]);
  return out.join("\n");
}
async function chat(answer: () => string, words = "update", tools = "none"): Promise<string[]> {
  const lines: string[] = [], say = (line: string): void => { lines.push(line); };
  await rules.run(words, { workspace: dir, agentId: "default", tools, switches: () => [], say, log: say, own: { openVault: () => {} },
    question: async (message: string) => { say(message); return answer(); } } as unknown as ChatCommandView);
  return lines;
}
const preview = async (...args: string[]): Promise<{ digest: string; words: string[] }> => JSON.parse(await cli("update", ...args, "--json"));

test.each([true, false])("a script reviews, signs and goes back with the original firewall set to %s", async firewall => {
  if (firewall) enable();
  const before = [listText(dir), policy()], seen = await preview();
  expect((await cli("show")).split("\n")[0]).toContain("amc rules update");
  expect(before).toEqual([YAML.stringify(defaultToolsConfig()), YAML.stringify(defaultActionPolicy())]);
  expect(seen.digest).toMatch(/^[a-f0-9]{64}$/);
  const printed = await cli("update");
  for (const line of seen.words) expect(printed).toContain(line);
  expect(printed).toContain("amc rules update");
  expect(printed).toContain(seen.digest);
  expect([listText(dir), policy()]).toEqual(before);
  expect(JSON.parse(await cli("update", "--yes", seen.digest, "--json"))).toMatchObject({ signed: true, digest: seen.digest, words: seen.words });
  expect(governorOutcomes(dir).canSwitchOn).toBe(false);
  expect(await cli("show")).not.toContain("amc rules update");
  expect(await cli("update")).toBe("This folder already has the working rules.");
  const back = await preview("--back");
  expect(await cli("update", "--back")).toContain("amc rules update --back");
  expect(await cli("update", "--back", "--yes", seen.digest)).toMatch(/changed while/);
  expect(process.exitCode).toBe(1);
  expect(await cli("update", "--back", "--yes", back.digest)).toContain("earlier rules");
  expect([listText(dir), policy()]).toEqual([firewall ? before[0] : YAML.stringify(startingToolsConfig()), before[1]]);
  expect(prompt).not.toHaveBeenCalled();
});

test("the terminal asks a question with no as its default in each direction", async () => {
  const before = policy();
  terminal(true);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  prompt.mockResolvedValueOnce({ yes: false }).mockResolvedValue({ yes: true });
  expect([await cli("update"), process.exitCode], "nobody signed").toEqual(["Nothing changed.", 1]);
  expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ type: "confirm", default: false })]);
  expect(policy()).toBe(before);
  expect(await cli("update")).toContain("working rules");
  expect([policy() === before, process.exitCode], "signed").toEqual([false, undefined]);
  expect((await press(dir, { names: ["grep"], on: false })).data?.also, "before another change of the list")
    .toContain("An owner can still go back to the rules before the working rules. After this change that way back is gone.");
  expect(await cli("update", "--back")).toContain("earlier rules");
  expect(policy()).toBe(before);
  expect(prompt).toHaveBeenCalledTimes(3);
});

test.each([true, false])("the chat asks after the preview with the original firewall set to %s", async firewall => {
  if (firewall) enable();
  const seen = await preview(), before = listText(dir), tools = firewall ? "workspace" : "none";
  terminal(true);
  const lines = await chat(() => "", "update", tools);
  expect(lines.slice(1, -2)).toEqual(seen.words);
  expect(lines.slice(-2)).toEqual(["Sign this change? (y/N) ", "Nothing changed."]);
  expect(listText(dir)).toBe(before);
  expect((await chat(() => "y", "update", tools)).at(-1)).toMatch(/working rules.*\/exit.*amc chat/);
  expect(governorOutcomes(dir).canSwitchOn).toBe(false);
  expect(await chat(() => "yes")).toEqual(["This folder already has the working rules."]);
});

/** The records as an earlier AMC left them, in a file that this process has not seen. */
function earlierRecords(): () => number {
  closeAllSqlitePools();
  const file = join(dir, ".amc/evidence.sqlite"), kept = join(dir, "kept.sqlite");
  const db = new Database(file);
  try { db.pragma("journal_mode = DELETE"); db.exec("DROP INDEX idx_events_session_rowid; DELETE FROM schema_migrations WHERE version=21"); } finally { db.close(); }
  renameSync(file, kept); copyFileSync(kept, file); rmSync(kept);
  rmSync(join(dir, updateMark));
  return () => { const seen = new Database(file, { readonly: true }); try { return seen.prepare("SELECT MAX(version) FROM schema_migrations").pluck().get() as number; } finally { seen.close(); } };
}
test("an earlier folder shows the review as it stands, and asks about its records only once the owner signs", async () => {
  enable();
  const version = earlierRecords(), before = policy(), told: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((text) => { told.push(String(text)); return true; });
  const typed = (...answers: string[]): Promise<string> => {
    vi.spyOn(process, "stdin", "get").mockReturnValue(Object.assign(Readable.from(answers), { isTTY: true }) as unknown as typeof process.stdin);
    told.length = 0;
    return withCommandUpdates(async () => { await beforeCommandUpdate("rules update", new Command()); return await cli("update"); });
  };
  for (const name of ["CI", "AMC_CONTAINER", "KUBERNETES_SERVICE_HOST"]) vi.stubEnv(name, undefined);
  prompt.mockResolvedValueOnce({ yes: false }).mockResolvedValue({ yes: true });
  expect(await typed()).toBe("Nothing changed.");
  expect(told.join("")).toContain("not only ./workspace/.");
  expect(told.join("")).not.toContain(updateMessage);
  expect(await typed("\n"), "the owner goes back at the question about the records").toBe("Nothing changed.");
  expect(told.join("").indexOf(updateMessage)).toBeGreaterThan(told.join("").indexOf("not only ./workspace/."));
  expect([version(), policy()]).toEqual([20, before]);
  expect(await typed("y\n")).toContain("AMC signed the working rules.");
  expect(version()).toBe(21);
  expect(policy()).not.toBe(before);
});

test("a script in an earlier folder updates the records only with the digest of this change", async () => {
  enable();
  const version = earlierRecords(), before = policy(), told: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((text) => { told.push(String(text)); return true; });
  const script = (...args: string[]): Promise<string> => withCommandUpdates(async () => {
    const command = new Command().option("--yes <digest>").exitOverride();
    command.parse(args.filter((arg) => arg !== "--json"), { from: "user" });
    await beforeCommandUpdate("rules update", command);
    return await cli("update", ...args);
  });
  const { digest } = JSON.parse(await script("--json")), passphrase = join(dir, "passphrase");
  expect(JSON.parse(await script("--yes", "a".repeat(64), "--json"))).toEqual({ ok: false, code: "RULES_CHANGED", message: "The rules changed while you read this. Look at the changes again." });
  expect([version(), policy(), told.join(""), process.exitCode]).toEqual([20, before, "", 1]);
  // The keys of an earlier folder stay closed at the start of a command, so the file with the passphrase opens them only now.
  writeFileSync(passphrase, "earlier-rules-test\n", { mode: 0o600 });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", passphrase);
  lockVault(dir);
  expect(JSON.parse(await script("--yes", digest, "--json"))).toMatchObject({ ok: true, signed: true, digest });
  expect(version()).toBe(21);
  expect(told.join("").split(updateMessage), "told once, without a question").toHaveLength(2);
});

test("an owner sees that a hand-written list stays, and reads again after a change", async () => {
  enable();
  const { digest } = await preview();
  changedList();
  const mine = listText(dir);
  expect(await cli("update", "--yes", digest)).toContain("changed while");
  expect(listText(dir)).toBe(mine);
  terminal(true);
  const seen = await chat(() => "");
  expect(seen.join(" ")).toContain("The list of tools stays as it is.");
  await expect(chat(() => { initToolsConfig(dir, defaultToolsConfig()); return "yes"; })).rejects.toThrow(/changed while/);
  changedList();
  await chat(() => "yes");
  expect(listText(dir)).toBe(mine);
});

test("a folder with a list from an earlier AMC gets the notice also when a yes works there already", async () => {
  enable();
  initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
  copyFileSync(new URL("./fixtures/default-tool-lists/2026-12-23.yaml", import.meta.url), join(dir, ".amc/tools.yaml"));
  signToolsConfig(dir);
  expect((await cli("show")).split("\n")[0]).toBe("This folder keeps the rules of an earlier AMC. amc rules update shows what would change.");
});

const ON_PAGE = "The terminal cannot make the rules of this folder less strict. An owner can choose Review working rules on the agent's rules page.";
const secondOwner = (): void => { addUser({ workspace: dir, username: "ben", password: "another long password", roles: ["OWNER"] }); };
test("where two owners work, the terminal shows the review and names the page where an owner signs", async () => {
  enable();
  initUsersConfig({ workspace: dir, username: "ana", password: PASSWORD });
  secondOwner();
  expect((await cli("show")).split("\n")[0]).toBe("This folder keeps the rules of an earlier AMC. amc rules update shows what would change.");
  const before = [listText(dir), policy()], seen = JSON.parse(await cli("update", "--json"));
  expect(seen).toMatchObject({ ok: false, code: "NOT_POSSIBLE", signed: false, digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(seen.words).toContain("The AI may then read and search every file of this folder without a question, not only ./workspace/.");
  expect(process.exitCode).toBe(1);
  const lines = ["This happens when an owner signs:", ...seen.words, "Nothing changed.", ON_PAGE];
  expect([await cli("update"), process.exitCode, seen.message]).toEqual([lines.join("\n"), 1, lines.join("\n")]);
  terminal(true);
  expect(await chat(() => { throw new Error("No question here."); })).toEqual(lines);
  expect(prompt).not.toHaveBeenCalled();
  expect([listText(dir), policy()]).toEqual(before);
});

test("where two owners work and the working rules count already, the terminal says so, and says who can go back", async () => {
  enable();
  initUsersConfig({ workspace: dir, username: "ana", password: PASSWORD });
  await cli("update", "--yes", (await preview()).digest);
  secondOwner();
  const signed = [listText(dir), policy()], back = await preview("--back");
  expect([await cli("update"), process.exitCode]).toEqual(["This folder already has the working rules.", undefined]);
  expect(JSON.parse(await cli("update", "--json"))).toEqual({ ok: true, message: "This folder already has the working rules." });
  const who = "The terminal cannot bring back the earlier rules of this folder, and no page has a button for it. docs/GOVERNOR.md shows an owner the request.";
  expect(back.words.join(" ")).toContain("The earlier list of tools comes back.");
  expect(await cli("update", "--back")).toBe(["This happens when an owner signs:", ...back.words, "Nothing changed.", who].join("\n"));
  expect(process.exitCode).toBe(1);
  expect(await cli("update", "--back", "--yes", back.digest)).toBe(who);
  expect([listText(dir), policy()]).toEqual(signed);
});

test.each([
  ["regulated work", () => mkdirSync(join(dir, "amc-control-plans", "regulated-starter"), { recursive: true }), ON_PAGE],
  ["a list that somebody wrote", changedList, "The list of tools stays as it is."],
  ["a policy that somebody changed", () => initActionPolicy(dir, { ...defaultActionPolicy(), actions: defaultActionPolicy().actions.map(rule => rule.actionClass === "WRITE_LOW" ? { ...rule, why: "The auditor asked for it." } : rule) }),
    "Saving or changing a file"]
] as const)("%s is strict on purpose: AMC pushes nobody, and the review is there for whoever asks", async (_, make, words) => {
  enable();
  make();
  expect(await cli("show")).toMatch(/^What an AI may do in this folder/);
  expect(await cli("show")).toContain("Only tried out in this folder, also after a yes.");
  expect(await cli("update")).toContain(words);
});

test("the terminal checks the owner again when a second account joins", async () => {
  initUsersConfig({ workspace: dir, username: "ana", password: PASSWORD });
  const before = policy(), { digest } = await preview();
  terminal(true);
  await expect(chat(() => {
    addUser({ workspace: dir, username: "ben", password: "another long password", roles: ["OPERATOR"] });
    return "y";
  })).rejects.toThrow(/owner.*Review working rules/);
  terminal(false);
  expect(await cli("update", "--yes", digest)).toContain("Review working rules");
  expect(process.exitCode).toBe(1);
  expect(policy()).toBe(before);
});

test("agent markers and agent mode keep the signed rules in place", async () => {
  const before = policy(), { digest } = await preview();
  vi.stubEnv("AMC_STARTED_BY_AI", "1");
  expect(await cli("update", "--yes", digest)).toContain("agent marker");
  terminal(true);
  await expect(chat(() => "yes")).rejects.toThrow(/agent marker/);
  vi.stubEnv("AMC_STARTED_BY_AI", "");
  setMode(dir, "agent");
  expect(() => assertCommandAllowed(dir, "rules update")).toThrow(/agent mode/);
  expect(await cli("update", "--yes", digest)).toContain("agent mode");
  expect(policy()).toBe(before);
});
