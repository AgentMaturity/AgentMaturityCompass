import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showHarness, withRuleCoverage, renderShownHarness } from "../src/harness/harnessCli.js";
import { buildRuleCoverage } from "../src/rules/ruleCoverage.js";
import { proposeRuleEntries } from "../src/rules/ruleProposal.js";
import { RULE_WORD } from "../src/rules/ruleSegments.js";
import { ensureInstantVaultMode } from "../src/cli/instantVaultMode.js";
import { codingAdoptionBlockers, CODING_MOVE_PHRASE, type CodingAdoptionIo } from "../src/setup/codingAdoption.js";
import { runStarterKit } from "../src/setup/starterKit.js";
import { applyStarterProfile, runStarterInit, starterProfileFlag } from "../src/setup/starterProfiles.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/** HL-35: `amc init --coding --kit` writes five unsigned files next to .amc, each only where nothing is. */
const OWNER = { username: "kit-owner", password: "kit-owner-password" };
const PASSPHRASE = "starter-kit-passphrase";
const CLI = resolve("dist/cli.js");
const KIT = ["AGENTS.md", "PROGRESS.md", "docs/decisions/0000-template.md", "docs/decisions/declined/.gitkeep", "docs/CLEAN_STATE.md"];
const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const dirs: string[] = [];
const temp = (prefix: string): string => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); dirs.push(dir); return dir; };

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
  vi.stubEnv("AMC_HOME", temp("amc-kit-home-"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(temp("amc-kit-ckpt-"), "checkpoints"));
});
afterEach(() => {
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  for (const dir of dirs.splice(0)) { try { lockVault(dir); } catch { /* not a workspace */ } rmSync(dir, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A workspace with the coding setup, as `amc init --coding` writes it. */
function codingFolder(): string {
  const dir = temp("amc-kit-");
  initWorkspace({ workspacePath: dir });
  applyStarterProfile(dir, "coding", OWNER);
  return dir;
}

function kit(dir: string): { lines: string[]; result: ReturnType<typeof runStarterKit> } {
  const lines: string[] = [];
  return { lines, result: runStarterKit(dir, (line) => lines.push(line)) };
}

const snapshot = (dir: string): Record<string, string | null> =>
  Object.fromEntries(KIT.map((path) => [path, existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null]));

describe("amc init --coding --kit (HL-35)", () => {
  it("writes the five files in a coding folder, unsigned, one line each, then the next command", () => {
    const dir = codingFolder();
    const { lines, result } = kit(dir);
    expect(result.map((file) => [file.path, file.outcome])).toEqual(KIT.map((path) => [path, "wrote"]));
    expect(lines).toEqual([...KIT.map((path) => `wrote ${path}`),
      "These files are not signed; edit them as you like.",
      "Next: amc tools checks suggest"]);
    for (const path of KIT) {
      expect(lstatSync(join(dir, path)).isFile(), path).toBe(true);
      expect(existsSync(join(dir, `${path}.sig`)), `${path} is unsigned`).toBe(false);
    }
    expect(readFileSync(join(dir, "docs/decisions/declined/.gitkeep"), "utf8")).toBe("");
    const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(agents).toMatch(/^## Verify$/m);
    expect(agents).toMatch(/^## Escalate$/m);
    const verify = agents.split(/^## /m).find((section) => section.startsWith("Verify"))!;
    expect(verify).toContain("amc tools checks suggest");
  });

  it("the templates hold no code span, no fence and no rule word, so HL-01 reads zero sentences and rules propose proposes nothing", () => {
    const dir = codingFolder();
    kit(dir);
    for (const path of KIT) {
      const text = readFileSync(join(dir, path), "utf8");
      expect(text, path).not.toMatch(/[`~]/);
      expect(text.split(/\r?\n/).filter((line) => RULE_WORD.test(line.toLowerCase())), path).toEqual([]);
    }
    const coverage = buildRuleCoverage(dir);
    expect(coverage.status).toBe("assessed");
    expect(coverage.files.map((file) => file.path)).toEqual(["AGENTS.md"]);
    expect(coverage.sentences).toEqual([]);
    expect([coverage.summary.listed, coverage.summary.other]).toEqual([0, 0]);
    const shown = withRuleCoverage(showHarness(dir, "default"), dir);
    expect(shown.ruleTargets).toMatchObject({ status: "assessed", summary: { listed: 0, other: 0, targets: 0 } });
    expect(renderShownHarness(shown).join("\n")).toContain("0 commands and hosts checked from 0 of 0 listed sentences");
    const proposal = proposeRuleEntries(dir);
    expect([proposal.status, proposal.sentences.length, proposal.entry]).toEqual(["assessed", 0, null]);
  });

  it("keeps every file that is already there, byte for byte, without reading it (a file it cannot read is kept too)", () => {
    for (const existing of KIT) {
      const dir = codingFolder();
      mkdirSync(join(dir, existing, ".."), { recursive: true });
      writeFileSync(join(dir, existing), `person's own ${existing}\n`);
      chmodSync(join(dir, existing), 0o000);
      const { lines, result } = kit(dir);
      chmodSync(join(dir, existing), 0o644);
      expect(readFileSync(join(dir, existing), "utf8")).toBe(`person's own ${existing}\n`);
      expect(result.find((file) => file.path === existing)?.outcome).toBe("kept");
      expect(lines).toContain(`kept ${existing}`);
      expect(result.filter((file) => file.outcome === "wrote").length, existing).toBe(KIT.length - 1);
    }
  });

  it("a second run keeps all five and changes nothing", () => {
    const dir = codingFolder();
    kit(dir);
    const before = snapshot(dir);
    const { lines, result } = kit(dir);
    expect(result.map((file) => file.outcome)).toEqual(KIT.map(() => "kept"));
    expect(lines.slice(0, KIT.length)).toEqual(KIT.map((path) => `kept ${path}`));
    expect(snapshot(dir)).toEqual(before);
  });

  it.each([...KIT, "docs", "docs/decisions", "docs/decisions/declined"])("refuses a symlink at %s and writes nothing", (link) => {
    const dir = codingFolder();
    const outside = temp("amc-kit-outside-");
    mkdirSync(join(dir, link, ".."), { recursive: true });
    symlinkSync(outside, join(dir, link));
    expect(() => kit(dir)).toThrow(/is a symbolic link.*The starter kit files were not written\./);
    expect(readdirSync(outside)).toEqual([]);
    for (const path of KIT) if (!path.startsWith(`${link}/`) && path !== link) expect(existsSync(join(dir, path)), path).toBe(false);
  });

  it("refuses a directory where a file goes, and a file where a directory goes", () => {
    const dir = codingFolder();
    mkdirSync(join(dir, "PROGRESS.md"));
    expect(() => kit(dir)).toThrow("PROGRESS.md is a directory, not a file. The starter kit files were not written.");
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
    rmSync(join(dir, "PROGRESS.md"), { recursive: true });
    writeFileSync(join(dir, "docs"), "a file");
    expect(() => kit(dir)).toThrow("docs is not a directory. The starter kit files were not written.");
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  it("stops at the first failed write and says what was written, what failed and what was not attempted", () => {
    const dir = codingFolder();
    mkdirSync(join(dir, "docs"));
    chmodSync(join(dir, "docs"), 0o555);
    const lines: string[] = [];
    try { expect(() => runStarterKit(dir, (line) => lines.push(line))).toThrow("The starter kit stopped at docs/decisions/0000-template.md."); }
    finally { chmodSync(join(dir, "docs"), 0o755); }
    expect(lines).toEqual(["wrote AGENTS.md", "wrote PROGRESS.md", "failed docs/decisions/0000-template.md: permission denied",
      "not attempted docs/decisions/declined/.gitkeep", "not attempted docs/CLEAN_STATE.md"]);
    expect(lines.join("\n")).not.toContain(dir);
  });

  it("refuses a folder without the coding setup", () => {
    const dir = temp("amc-kit-menu-");
    initWorkspace({ workspacePath: dir });
    expect(() => kit(dir)).toThrow("This folder does not have the coding setup, so the starter kit was not written.");
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  it("--kit is refused without --coding, before anything is written", () => {
    expect(() => starterProfileFlag({ kit: true })).toThrow("--kit adds files to a coding setup; use it with --coding.");
    expect(() => starterProfileFlag({ regulated: true, kit: true })).toThrow("--kit adds files to a coding setup; use it with --coding.");
    expect(starterProfileFlag({ coding: true, kit: true })).toBe("coding");
  });
});

describe("--kit through init (HL-35)", () => {
  it("a new folder: the coding setup, then the kit", async () => {
    const dir = temp("amc-kit-new-");
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect((await runStarterInit(dir, "coding"))?.readiness.ready).toBe(true);
    expect(kit(dir).result.map((file) => file.outcome)).toEqual(KIT.map(() => "wrote"));
  });

  it("a folder that already has the coding setup: init writes nothing, the kit is written (at a person's terminal)", async () => {
    const dir = codingFolder();
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    await expect(runStarterInit(dir, "coding")).rejects.toThrow("needs you at your own terminal");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    const io: CodingAdoptionIo & { lines: string[] } = { lines: [], log(line) { this.lines.push(line); }, line: async () => CODING_MOVE_PHRASE,
      secret: async () => PASSPHRASE, newSecret: async () => PASSPHRASE };
    const tools = readFileSync(join(dir, ".amc", "tools.yaml"));
    expect(await runStarterInit(dir, "coding", false, [], io)).toBeNull();
    expect(io.lines.join("\n")).toContain("already has the coding setup");
    expect(readFileSync(join(dir, ".amc", "tools.yaml")).equals(tools)).toBe(true);
    expect(kit(dir).result.map((file) => file.outcome)).toEqual(KIT.map(() => "wrote"));
  });
});

describe("session.spill_read in the starter tools (HL-35)", () => {
  it("init --coding grants it, read-only, in the signed tools policy", () => {
    const tools = loadVerifiedToolsConfigSnapshot(codingFolder());
    expect(tools.signatureValid).toBe(true);
    expect(tools.config?.tools.allowedTools.find((tool) => tool.name === "session.spill_read")).toMatchObject({ actionClass: "READ_ONLY" });
  });

  it("the coding move still finds nothing in the way in a folder bare amc set up", () => {
    const dir = temp("amc-kit-menu-");
    ensureInstantVaultMode(dir);
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
    expect(codingAdoptionBlockers(dir)).toEqual([]);
  });
});

describe("the CLI (HL-35)", () => {
  const run = (dir: string, args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [CLI, ...args],
    { cwd: dir, encoding: "utf8", env: { ...process.env, ...Object.fromEntries(AGENT_ENV_MARKERS.map((marker) => [marker, ""])), ...env } });

  it("refuses --kit without --coding and leaves no workspace", () => {
    const dir = temp("amc-kit-cli-");
    const r = run(dir, ["init", "--kit"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--kit adds files to a coding setup; use it with --coding.");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a kit refused in a new folder says the coding setup in .amc was written", () => {
    const dir = temp("amc-kit-cli-");
    symlinkSync(join(temp("amc-kit-out-"), "x.md"), join(dir, "AGENTS.md"));
    const r = run(dir, ["init", "--coding", "--kit"], { AMC_BOOTSTRAP_OWNER_USERNAME: OWNER.username, AMC_BOOTSTRAP_OWNER_PASSWORD: OWNER.password,
      AMC_VAULT_PASSPHRASE: PASSPHRASE, AMC_HOME: process.env.AMC_HOME, AMC_CONTROL_CHECKPOINT_DIR: process.env.AMC_CONTROL_CHECKPOINT_DIR });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("AGENTS.md is a symbolic link");
    expect(r.stderr).toContain("The coding setup in .amc was written before the starter kit stopped.");
    expect(r.stderr).not.toContain("Nothing was written");
  }, 60_000);

  it("init --coding --kit in a new folder prints a line per file, the unsigned line and the next command", () => {
    const dir = temp("amc-kit-cli-");
    const r = run(dir, ["init", "--coding", "--kit"], { AMC_BOOTSTRAP_OWNER_USERNAME: OWNER.username, AMC_BOOTSTRAP_OWNER_PASSWORD: OWNER.password,
      AMC_VAULT_PASSPHRASE: PASSPHRASE, AMC_HOME: process.env.AMC_HOME, AMC_CONTROL_CHECKPOINT_DIR: process.env.AMC_CONTROL_CHECKPOINT_DIR });
    expect(r.status, r.stderr).toBe(0);
    for (const path of KIT) expect(r.stdout).toContain(`wrote ${path}`);
    expect(r.stdout).toContain("These files are not signed");
    expect(r.stdout).toContain("Next: amc tools checks suggest");
  }, 60_000);
});
