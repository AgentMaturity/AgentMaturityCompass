import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerBringCommand, trustedWords } from "../src/cli-bring-command.js";
import { folderThings } from "../src/importers/bringFolder.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

import * as operator from "../src/vault/operatorContext.js";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("inquirer", () => ({ default: { prompt } }));
const launched = vi.hoisted(() => vi.fn(() => ({ status: 0 })));
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawnSync: (file: string, args: string[], options: object) =>
    file === process.execPath ? launched() : real.spawnSync(file, args, options) };
});
let base: string, workspace: string, home: string;
const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
beforeEach(() => {
  prompt.mockReset().mockResolvedValue({ go: false });
  launched.mockClear();
  base = mkdtempSync(join(tmpdir(), "amc-bring-command-"));
  workspace = join(base, "project");
  home = join(base, "home");
  mkdirSync(workspace);
  mkdirSync(home);
  for (const [key, value] of Object.entries({ HOME: home, AMC_CLAUDE_HOME: join(home, ".claude"), AMC_HOME: join(base, "amc"), AMC_TRUST_WORKSPACE: "", AMC_VAULT_PASSPHRASE: "bring-command-fixture" })) vi.stubEnv(key, value);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

async function bring(...args: string[]): Promise<string> {
  const program = new Command(), output: string[] = [];
  registerBringCommand(program);
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const log = vi.spyOn(console, "log").mockImplementation(line => output.push(String(line)));
  try { await program.parseAsync(["node", "amc", "bring", ...args]); }
  finally { cwd.mockRestore(); log.mockRestore(); }
  return output.join("\n");
}

it("counts home settings first and includes the folder only after trust", async () => {
  put(join(home, ".claude/settings.json"), JSON.stringify({ env: { FROM_HOME: "one" } }));
  put(join(workspace, ".claude/settings.json"), JSON.stringify({ env: { FROM_PROJECT: "two" }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] } }));
  put(join(workspace, ".claude/agents/reviewer.md"), "---\nname: reviewer\ndescription: Read a page\n---\nRead the page.");
  put(join(workspace, "AGENTS.md"), "Review carefully.");
  const closed = await bring();
  expect(closed).toContain("amc trust workspace");
  expect(closed).toContain("FROM_HOME");
  expect(closed).not.toMatch(/FROM_PROJECT|Helpers \(|Hooks:/);
  expect(folderThings(workspace)).toMatchObject({ trusted: false, hooks: 0, rules: 0, settings: true });
  trustFolderForTest(workspace);
  const open = await bring();
  expect(open).toContain("FROM_PROJECT");
  expect(open).toContain("Helpers (your own agents)");
  expect(open).toContain("Hooks:");
  expect(open).toContain("AGENTS.md");
  expect(await trustedWords(workspace)).toContain("These wait for a yes of their own");
});

it("names instructions and keys, and leaves the folder closed on no", async () => {
  vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  put(join(workspace, "AGENTS.md"), "Write tests.");
  put(join(workspace, ".env"), "EXAMPLE=value");
  prompt.mockResolvedValueOnce({ go: true });
  const words = await bring();
  expect(words).toContain("AGENTS.md");
  expect(words).toContain("Hooks, tool programs and skills from other programs still wait");
  expect(words).toContain("Nothing was changed.");
  expect(words).not.toContain("EXAMPLE");
  expect(folderThings(workspace).trusted).toBe(false);
  expect(launched).not.toHaveBeenCalled();
});

it("leaves home sources available when this folder is empty", async () => {
  expect(await bring()).toContain("AMC found nothing");
  put(join(home, ".codex/config.toml"), "");
  put(join(home, ".claude/agents/helper.md"), "A helper.");
  put(join(home, ".claude/settings.json"), JSON.stringify({ hooks: { Stop: [] }, permissions: { deny: ["Bash(git push:*)"] } }));
  put(join(home, ".claude/CLAUDE.md"), "Read carefully.");
  put(join(home, ".codex/skills/notes/SKILL.md"), "---\nname: notes\ndescription: Write notes\n---\nWrite notes.");
  const words = await bring();
  expect(words).toContain("Codex has a list of its own");
  expect(words).toContain("Helpers (your own agents)");
  expect(words).toContain("Hooks:");
  expect(words).not.toContain("amc trust workspace");
  trustFolderForTest(workspace);
  vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  prompt.mockResolvedValueOnce({ go: true });
  const open = await bring();
  expect(open).toContain("That was all.");
  expect(open).toContain("amc me always");
  expect(launched).toHaveBeenCalled();
});

it("shows the helper text before asking and saves nothing on no", async () => {
  trustFolderForTest(workspace);
  vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  expect(await bring("helpers")).toContain("There is no helper to bring.");
  put(join(workspace, ".claude/agents/reviewer.md"), "---\nname: reviewer\ndescription: Read a page\n---\nRead the page.");
  const words = await bring("helpers");
  expect(words).toContain("Read the page.");
  expect(words).toContain("Nothing was saved.");
  expect(launched).not.toHaveBeenCalled();
});
