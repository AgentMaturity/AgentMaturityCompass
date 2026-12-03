import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/setup/codingAdoption.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/setup/codingAdoption.js")>()),
  readTypedLine: vi.fn()
}));

import { resolveVerifyOnStop } from "../src/agent/verifyOnStop.js";
import { workspaceCheckFailed, type TurnCheckRow } from "../src/agent/turnVerification.js";
import { registerToolsCommands } from "../src/cli-tools-commands.js";
import { readTypedLine } from "../src/setup/codingAdoption.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { ChecksWriteRefused, suggestChecks, writeSuggestedChecks } from "../src/toolhub/checkSuggestions.js";
import { signToolsConfig, toolsConfigPath, toolsConfigSigPath, verifyToolsConfigSignature } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * HL-07: `amc tools checks suggest` proposes checks from fixed root files with commands from a fixed table, prints by
 * default, and with --write adds only the ids a person types at a terminal, editing the verified bytes and signing.
 */

const typed = vi.mocked(readTypedLine);
const HEADER = "# Reviewed by hand: keep this comment\n";
function policy(checks?: unknown[], bashDeny: string[] = ["(^|\\s)curl(\\s|$)"], bash = true): string {
  return HEADER + YAML.stringify({ tools: { version: 1, denyByDefault: true, futureKey: { kept: true }, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] } },
    ...(bash ? [{ name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: bashDeny } }] : [])],
  ...(checks === undefined ? {} : { afterEdits: { checks } }) } });
}

let workspace: string;
let previousCwd: string;
let previousExitCode: typeof process.exitCode;
const tty = { stdin: Object.getOwnPropertyDescriptor(process.stdin, "isTTY"), stdout: Object.getOwnPropertyDescriptor(process.stdout, "isTTY") };
function setTty(value: boolean): void {
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value, configurable: true });
}
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "tools-checks-suggest-fixture");
  previousCwd = process.cwd(); previousExitCode = process.exitCode;
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-checks-suggest-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  process.chdir(workspace);
  process.exitCode = 0;
});
afterEach(() => {
  process.chdir(previousCwd); process.exitCode = previousExitCode;
  for (const [stream, descriptor] of [[process.stdin, tty.stdin], [process.stdout, tty.stdout]] as const) {
    if (descriptor) Object.defineProperty(stream, "isTTY", descriptor); else delete (stream as { isTTY?: boolean }).isTTY;
  }
  try { lockVault(workspace); } catch { /* not unlocked */ }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); typed.mockReset();
  rmSync(workspace, { recursive: true, force: true });
});

function signed(text: string): void { writeFileSync(toolsConfigPath(workspace), text); signToolsConfig(workspace); }
const file = (name: string, text: string) => writeFileSync(join(workspace, name), text);
const pkg = (scripts: Record<string, unknown>) => file("package.json", JSON.stringify({ name: "x", scripts }));
const ids = () => suggestChecks(workspace).suggestions.map(s => s.id);

async function run(...args: string[]): Promise<{ out: string; err: string }> {
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const program = new Command(); registerToolsCommands(program);
  await program.parseAsync(["tools", "checks", "suggest", ...args], { from: "user" });
  const text = (spy: typeof out) => spy.mock.calls.map(call => String(call[0])).join("\n");
  const result = { out: text(out), err: text(err) };
  out.mockRestore(); err.mockRestore();
  return result;
}

describe("detection", () => {
  it("proposes only the fixed script names, with the fixed command; a script named deploy is never proposed", () => {
    signed(policy());
    pkg({ test: "vitest run", lint: "oxlint", typecheck: "tsc", build: "tsc -b", deploy: "npm run test" });
    const report = suggestChecks(workspace);
    expect(report.suggestions.map(s => [s.id, s.command])).toEqual([["typecheck", "npm run typecheck"], ["lint", "npm run lint"], ["test", "npm run test"], ["build", "npm run build"]]);
    expect(report.suggestions.find(s => s.id === "test")?.shownScript).toBe("vitest run");
    expect(JSON.stringify(report)).not.toContain("deploy");
  });

  it("never copies a script body or name into a command", () => {
    signed(policy());
    pkg({ test: "rm -rf / && evil", "test; evil": "x" });
    const [only, ...rest] = suggestChecks(workspace).suggestions;
    expect(rest).toEqual([]);
    expect(only?.command).toBe("npm run test");
  });

  it("chooses the package manager from the lock file: pnpm first, then yarn, else npm", () => {
    signed(policy()); pkg({ test: "t" });
    expect(suggestChecks(workspace).suggestions[0]?.command).toBe("npm run test");
    file("yarn.lock", "");
    expect(suggestChecks(workspace).suggestions[0]?.command).toBe("yarn run test");
    file("pnpm-lock.yaml", "");
    expect(suggestChecks(workspace).suggestions[0]?.command).toBe("pnpm run test");
  });

  it("refuses a symlinked root file and reads nothing through it", () => {
    signed(policy());
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "amc-checks-target-")));
    writeFileSync(join(elsewhere, "package.json"), JSON.stringify({ scripts: { test: "t" } }));
    symlinkSync(join(elsewhere, "package.json"), join(workspace, "package.json"));
    const report = suggestChecks(workspace);
    rmSync(elsewhere, { recursive: true, force: true });
    expect(report.files.find(f => f.name === "package.json")?.status).toBe("symlink-refused");
    expect(report.suggestions).toEqual([]);
  });

  it("does not read a root file over 256 KiB", () => {
    signed(policy());
    file("package.json", JSON.stringify({ scripts: { test: "t" }, pad: "x".repeat(256 * 1024) }));
    const report = suggestChecks(workspace);
    expect(report.files.find(f => f.name === "package.json")?.status).toBe("too-large");
    expect(report.suggestions).toEqual([]);
  });

  it("shows a script body with controls and newlines as escapes on one line, cut at 200 characters with a mark", () => {
    signed(policy());
    pkg({ test: "a\u001b[2Jb\nFORGED LINE", lint: "y".repeat(300) });
    const shown = Object.fromEntries(suggestChecks(workspace).suggestions.map(s => [s.id, s.shownScript]));
    expect(shown.test).toBe("a\\u001b[2Jb\\nFORGED LINE");
    expect(shown.lint).toBe(`${"y".repeat(200)} [cut]`);
  });

  it("uses the fixed rows for go.mod, Cargo.toml, pyproject.toml and Makefile; the first row wins an id", () => {
    signed(policy());
    file("go.mod", "module x\n"); file("Cargo.toml", "[package]\n");
    file("pyproject.toml", "[tool.pytest.ini_options]\n[tool.ruff]\n"); file("Makefile", "lint:\n\techo\n");
    const report = suggestChecks(workspace);
    expect(report.suggestions.map(s => [s.id, s.command])).toEqual([["vet", "go vet ./..."], ["test", "go test ./..."], ["build", "go build ./..."],
      ["check", "cargo check"], ["lint", "cargo clippy"]]);
    expect(report.skipped.map(s => `${s.id}:${s.source}`)).toEqual(["test:Cargo.toml", "test:pyproject.toml", "lint:pyproject.toml", "lint:Makefile"]);
  });

  it("skips an id the signed list already has", () => {
    signed(policy([{ id: "test", title: "t", command: "npm test" }])); pkg({ test: "t", lint: "l" });
    expect(ids()).toEqual(["lint"]);
    expect(suggestChecks(workspace).currentChecks).toEqual(["test"]);
  });

  it("preflights each command against the signed bash entry, and says so when there is none or the policy is missing", () => {
    pkg({ test: "t" });
    signed(policy(undefined, ["(^|\\s)npm(\\s|$)"]));
    expect(suggestChecks(workspace).suggestions[0]?.preflight).toEqual({ ok: false, reason: expect.stringContaining("npm") });
    signed(policy());
    expect(suggestChecks(workspace).suggestions[0]?.preflight?.ok).toBe(true);
    signed(policy(undefined, [], false));
    expect(suggestChecks(workspace).suggestions[0]?.preflight).toEqual({ ok: false, reason: "the signed policy has no bash entry" });
    rmSync(toolsConfigPath(workspace)); rmSync(toolsConfigSigPath(workspace));
    const report = suggestChecks(workspace);
    expect([report.toolsFile.status, report.suggestions[0]?.preflight]).toEqual(["missing", null]);
  });
});

describe("amc tools checks suggest", () => {
  it("prints by default, writes nothing and exits 0", async () => {
    signed(policy()); pkg({ test: "t\u001b[31m" });
    const before = readFileSync(toolsConfigPath(workspace));
    const { out } = await run();
    expect(out).toContain("test: npm run test");
    expect(out).toContain("the script now: t\\u001b[31m");
    expect(out).toContain("Nothing was written.");
    expect(out).not.toContain("\u001b");
    expect(process.exitCode).toBe(0);
    expect(readFileSync(toolsConfigPath(workspace)).equals(before)).toBe(true);
  });

  it("--json prints the report", async () => {
    signed(policy()); pkg({ test: "t" });
    const report = JSON.parse((await run("--json")).out) as { schemaVersion: string; suggestions: { id: string }[] };
    expect([report.schemaVersion, report.suggestions.map(s => s.id)]).toEqual(["amc.tools-checks-suggest/v1", ["test"]]);
  });

  it("--write refuses without a terminal and writes nothing", async () => {
    signed(policy()); pkg({ test: "t" }); setTty(false);
    const before = readFileSync(toolsConfigPath(workspace));
    const { err } = await run("--write");
    expect(err).toContain("only at a terminal");
    expect(process.exitCode).toBe(1);
    expect(typed).not.toHaveBeenCalled();
    expect(readFileSync(toolsConfigPath(workspace)).equals(before)).toBe(true);
  });

  it("--write adds the typed ids, keeps comments and other keys, signs, and turns the checks on", async () => {
    signed(policy([{ id: "unit", title: "Unit", command: "npm test" }]).replace("allowedTools:", "# grants below\n  allowedTools:"));
    pkg({ test: "t", lint: "l" }); setTty(true); typed.mockResolvedValue("lint test");
    const before = YAML.parse(readFileSync(toolsConfigPath(workspace), "utf8")) as { tools: Record<string, unknown> & { afterEdits: { checks: unknown[] } } };
    expect(resolveVerifyOnStop(workspace, false, undefined).plan?.checks.map(c => c.id)).toEqual(["unit"]);
    const { out } = await run("--write");
    expect(process.exitCode).toBe(0);
    const text = readFileSync(toolsConfigPath(workspace), "utf8");
    expect(text.startsWith(HEADER)).toBe(true);
    expect(text).toContain("# grants below");
    expect(verifyToolsConfigSignature(workspace).valid).toBe(true);
    const after = YAML.parse(text) as typeof before;
    expect(after.tools.afterEdits.checks).toEqual([...before.tools.afterEdits.checks,
      { id: "lint", title: "npm run lint", command: "npm run lint", timeoutMs: 120000 }, { id: "test", title: "npm run test", command: "npm run test", timeoutMs: 120000 }]);
    expect({ ...after.tools, afterEdits: null }).toEqual({ ...before.tools, afterEdits: null });
    const resolved = resolveVerifyOnStop(workspace, false, undefined);
    expect([resolved.setting, resolved.plan?.checks.map(c => c.id)]).toEqual(["on", ["unit", "lint", "test"]]);
    expect(out).toContain("exits 1 when a check fails or needed an approval nobody gave");
    // The two cases that sentence names, under the setting the write produced.
    const row = (status: TurnCheckRow["status"], reason: TurnCheckRow["reason"]) => ({ turn: 1, changes: 1, status, reason, verifyOnStop: "on", eventId: "e" }) as TurnCheckRow;
    expect(workspaceCheckFailed(row("changed-and-checked-fail", null))).toBe(true);
    expect(workspaceCheckFailed(row("changed-unchecked", "check-approval-not-given"))).toBe(true);
    // The signature covers the command text: a changed script body leaves the same signed check in force.
    pkg({ test: "something else", lint: "l" });
    expect(resolveVerifyOnStop(workspace, false, undefined).plan?.checks.find(c => c.id === "test")?.command).toBe("npm run test");
  });

  it("--write adds nothing for an answer that is not all or suggested ids", async () => {
    signed(policy()); pkg({ test: "t", deploy: "d" }); setTty(true);
    const before = readFileSync(toolsConfigPath(workspace));
    for (const answer of ["deploy", "", "test test", "yes", null]) {
      typed.mockResolvedValueOnce(answer); process.exitCode = 0;
      expect((await run("--write")).err).toContain("Nothing was written.");
      expect(process.exitCode).toBe(1);
    }
    expect(readFileSync(toolsConfigPath(workspace)).equals(before)).toBe(true);
  });

  it("--write refuses when the pair does not verify, and leaves the file as it was", async () => {
    signed(policy()); pkg({ test: "t" }); setTty(true); typed.mockResolvedValue("all");
    writeFileSync(toolsConfigPath(workspace), `${policy()}# unsigned edit\n`);
    const before = readFileSync(toolsConfigPath(workspace));
    const { err } = await run("--write");
    expect(err).toContain("does not verify");
    expect(process.exitCode).toBe(1);
    expect(readFileSync(toolsConfigPath(workspace)).equals(before)).toBe(true);
    expect(verifyToolsConfigSignature(workspace).valid).toBe(false);
  });

  it("keeps the starter file's header comment", async () => {
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(realpathSync(mkdtempSync(join(tmpdir(), "amc-checks-ckpt-"))), "checkpoints"));
    const starter = realpathSync(mkdtempSync(join(tmpdir(), "amc-checks-starter-")));
    try {
      initWorkspace({ workspacePath: starter });
      applyStarterProfile(starter, "coding", { username: "owner", password: "owner-password-for-tests" });
      const header = readFileSync(toolsConfigPath(starter), "utf8").split("\n").filter(line => line.startsWith("#"));
      expect(header.length).toBeGreaterThan(3);
      await writeSuggestedChecks(starter, [{ id: "test", title: "npm run test", command: "npm run test", timeoutMs: 120000 }]);
      const lines = readFileSync(toolsConfigPath(starter), "utf8").split("\n");
      for (const line of header) expect(lines).toContain(line);
      expect(verifyToolsConfigSignature(starter).valid).toBe(true);
    } finally { try { lockVault(starter); } catch { /* not unlocked */ } rmSync(starter, { recursive: true, force: true }); }
  });
});

describe("writeSuggestedChecks refusals", () => {
  const check = (id: string) => ({ id, title: id, command: `make ${id}`, timeoutMs: 1000 });
  async function refused(chosen: ReturnType<typeof check>[], message: RegExp): Promise<void> {
    const before = readFileSync(toolsConfigPath(workspace));
    await expect(writeSuggestedChecks(workspace, chosen)).rejects.toThrow(ChecksWriteRefused);
    await expect(writeSuggestedChecks(workspace, chosen)).rejects.toThrow(message);
    expect(readFileSync(toolsConfigPath(workspace)).equals(before)).toBe(true);
  }

  it("refuses an id that exists already", async () => {
    signed(policy([check("test")]));
    await refused([check("lint"), check("test")], /exists already/);
  });

  it("refuses a list over 8", async () => {
    signed(policy(["a", "b", "c", "d", "e", "f", "g"].map(check)));
    await refused([check("h"), check("i")], /at most 8/);
    await expect(writeSuggestedChecks(workspace, [check("h")])).resolves.toMatchObject({ checks: ["a", "b", "c", "d", "e", "f", "g", "h"] });
  });

  it("runs the freezer on the merged list before signing", async () => {
    signed(policy());
    await refused([check("bad id")], /would not load/);
  });

  it("refuses when tools.yaml is missing", async () => {
    rmSync(toolsConfigPath(workspace), { force: true }); rmSync(toolsConfigSigPath(workspace), { force: true });
    await expect(writeSuggestedChecks(workspace, [check("x")])).rejects.toThrow(/no AMC tool policy/);
  });
});
