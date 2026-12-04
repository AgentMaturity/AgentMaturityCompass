import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditRepository, renderAudit } from "../src/harness/harnessAudit.js";
import { noteFolderInitialisedWithoutConsent, trustWorkspace } from "../src/security/workspaceTrust.js";
import { runStarterKit } from "../src/setup/starterKit.js";
import { applyStarterProfile, runStarterInit } from "../src/setup/starterProfiles.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/** HL-36: `amc harness audit`, read-only findings about a repository's agent setup. */
const OWNER = { username: "audit-owner", password: "audit-owner-password" };
const PASSPHRASE = "harness-audit-passphrase";
const CLI = resolve("dist/cli.js");
const dirs: string[] = [];
const temp = (prefix: string): string => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); dirs.push(dir); return dir; };

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
  vi.stubEnv("AMC_HOME", temp("amc-audit-home-"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(temp("amc-audit-ckpt-"), "checkpoints"));
});
afterEach(() => {
  for (const dir of dirs.splice(0)) { try { lockVault(dir); } catch { /* not a workspace */ } rmSync(dir, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A trusted coding folder with signed checks, PROGRESS.md, docs/decisions and an AGENTS.md: no finding. */
function cleanFolder(): string {
  const dir = temp("amc-audit-");
  initWorkspace({ workspacePath: dir });
  applyStarterProfile(dir, "coding", OWNER);
  signChecks(dir, true);
  writeFileSync(join(dir, "AGENTS.md"), "# Project\n\nA small project.\n");
  writeFileSync(join(dir, "PROGRESS.md"), "# Progress\n");
  mkdirSync(join(dir, "docs", "decisions"), { recursive: true });
  trustWorkspace(dir, "command");
  return dir;
}

function signChecks(dir: string, on: boolean): void {
  const config = loadToolsConfig(dir);
  const { afterEdits: _drop, ...tools } = config.tools;
  void _drop;
  initToolsConfig(dir, { ...config, tools: { ...tools, ...(on ? { afterEdits: { checks: [{ id: "tests", title: "Tests", command: "npm test", timeoutMs: 20_000 }] } } : {}) } });
}

const codes = (dir: string, model?: string) => auditRepository(dir, model === undefined ? {} : { model }).findings.map((f) => `${f.level}:${f.area}:${f.code}`);

/** Every file under a folder with its size and mtime, to show the audit writes nothing. */
function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = statSync(path);
      out.push(`${relative(root, path)} ${stat.size} ${stat.mtimeMs}`);
      if (stat.isDirectory()) walk(path);
    }
  };
  walk(root);
  return out;
}

describe("amc harness audit findings (HL-36)", () => {
  it("a clean folder has none, exit 0; no workspace file changes and a signed check command is not run", () => {
    const dir = cleanFolder();
    const marker = join(dir, "check-ran.marker");
    const config = loadToolsConfig(dir);
    initToolsConfig(dir, { ...config, tools: { ...config.tools, afterEdits: { checks: [{ id: "marker", title: "Marker", command: `touch ${marker}`, timeoutMs: 20_000 }] } } });
    trustWorkspace(dir, "command");
    const before = tree(dir);
    const audit = auditRepository(dir);
    expect(audit.findings).toEqual([]);
    expect(audit.exitCode).toBe(0);
    expect(tree(dir)).toEqual(before);
    expect(existsSync(marker)).toBe(false);
    expect(renderAudit(audit).at(-1)).toContain("No file in the workspace was changed and no check command was run.");
  });

  it("no signed afterEdits.checks is critical, exit 1", () => {
    const dir = cleanFolder();
    signChecks(dir, false);
    trustWorkspace(dir, "command");
    expect(codes(dir)).toEqual(["critical:verification:no-signed-checks"]);
    expect(auditRepository(dir).exitCode).toBe(1);
  });

  it("an instruction file the loader omits is critical (a 200 KiB AGENTS.md)", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "AGENTS.md"), `# Big\n${"x".repeat(200 * 1024)}\n`);
    const audit = auditRepository(dir);
    expect(audit.findings).toEqual([expect.objectContaining({ area: "instructions", level: "critical", code: "instruction-file-omitted", path: "AGENTS.md" })]);
    expect(audit.findings[0]!.detail).toContain("oversize");
    expect(audit.exitCode).toBe(1);
  });

  it("two loaded instruction files that differ are critical; byte-identical ones are not", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "CLAUDE.md"), readFileSync(join(dir, "AGENTS.md")));
    expect(codes(dir)).toEqual([]);
    writeFileSync(join(dir, "AGENTS.local.md"), "# Mine\n\nPersonal additions.\n");
    expect(codes(dir)).toEqual([]);
    expect(renderAudit(auditRepository(dir))).toContain("Local overlay files (such as AGENTS.local.md) are not compared with the shared instruction files.");
    writeFileSync(join(dir, "CLAUDE.md"), "# Other\n\nSomething else.\n");
    expect(codes(dir)).toEqual(["critical:instructions:instruction-files-differ"]);
    expect(auditRepository(dir).findings[0]!.detail).toContain("AGENTS.md, CLAUDE.md");
  });

  it("a CLAUDE.md that only imports AGENTS.md is not a difference; the advice names the import line", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "CLAUDE.md"), "@AGENTS.md\n");
    expect(codes(dir)).toEqual([]);
    writeFileSync(join(dir, "CLAUDE.md"), "@AGENTS.md\nAlso this.\n");
    const audit = auditRepository(dir);
    expect(audit.findings.map((f) => f.code)).toEqual(["instruction-files-differ"]);
    expect(audit.findings[0]!.detail).toContain("hold only the line @AGENTS.md");
    expect(audit.findings[0]!.detail).not.toContain("copies");
  });

  it("CLAUDE.md without AGENTS.md is recommended", () => {
    const dir = cleanFolder();
    rmSync(join(dir, "AGENTS.md"));
    writeFileSync(join(dir, "CLAUDE.md"), "# Project\n");
    expect(codes(dir)).toEqual(["recommended:instructions:claude-md-without-agents-md"]);
    expect(auditRepository(dir).exitCode).toBe(0);
  });

  it("loaded instruction bytes over a quarter of the --model window is recommended, stated as an estimate; an unknown model is said so", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "AGENTS.md"), `# Big\n${"word ".repeat(12_900)}\n`); // 64,507 bytes, about 16,127 tokens
    expect(codes(dir)).toEqual([]);
    expect(codes(dir, "gpt-4o")).toEqual([]); // 128,000 tokens: a quarter is 32,000
    writeFileSync(join(dir, "CLAUDE.md"), `# Big too\n${"wordy ".repeat(10_750)}\n`); // 64,511 bytes; together about 32,255 tokens
    const audit = auditRepository(dir, { model: "gpt-4o" });
    expect(audit.findings.map((f) => f.code)).toEqual(["instruction-files-differ", "instructions-over-quarter-window"]);
    expect(audit.findings[1]!.detail).toBe("The loaded instruction files are 129018 bytes, about 32255 tokens (an estimate: bytes divided by 4), "
      + "over a quarter of gpt-4o's 128000-token context window.");
    expect(codes(dir).filter((code) => code.includes("quarter"))).toEqual([]);
    const unknown = auditRepository(dir, { model: "no-such-model" });
    expect(unknown.findings.map((f) => f.code)).not.toContain("instructions-over-quarter-window");
    expect(renderAudit(unknown).join("\n")).toContain("no-such-model is not in AMC's model catalog");
  });

  it("exactly a quarter of the window is not over it; one byte more is", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "AGENTS.md"), "a".repeat(64_000));
    writeFileSync(join(dir, "CLAUDE.md"), "b".repeat(64_000)); // 128,000 bytes: 32,000 tokens, a quarter of gpt-4o's 128,000
    expect(codes(dir, "gpt-4o").filter((code) => code.includes("quarter"))).toEqual([]);
    writeFileSync(join(dir, "CLAUDE.md"), "b".repeat(64_004));
    expect(codes(dir, "gpt-4o").filter((code) => code.includes("quarter"))).toEqual(["recommended:instructions:instructions-over-quarter-window"]);
  });

  it("a command named in AGENTS.md that the tools policy does not refuse is recommended", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "AGENTS.md"), "# Rules\n\nNever run `git push --force`.\n");
    expect(codes(dir)).toEqual(["recommended:verification:rule-targets-not-refused"]);
  });

  it("an untrusted folder: coverage is not checked, said as a recommended finding and never counted as clean", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "AGENTS.md"), "# Rules\n\nNever run `git push --force`.\n");
    vi.stubEnv("AMC_HOME", temp("amc-audit-other-home-"));
    noteFolderInitialisedWithoutConsent(dir);
    const audit = auditRepository(dir);
    expect(audit.findings.map((f) => `${f.level}:${f.area}:${f.code}`)).toEqual(["recommended:scope:folder-not-trusted"]);
    expect(audit.findings[0]!.detail).toContain("not checked");
    expect(audit.findings[0]!.detail).not.toContain("loads none of them");
  });

  it("no PROGRESS.md and no docs/decisions are recommended; a file named docs/decisions is not the folder", () => {
    const dir = cleanFolder();
    rmSync(join(dir, "PROGRESS.md"));
    rmSync(join(dir, "docs"), { recursive: true });
    expect(codes(dir)).toEqual(["recommended:state:no-progress-file", "recommended:lifecycle:no-decisions-folder"]);
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "decisions"), "not a folder");
    expect(codes(dir)).toContain("recommended:lifecycle:no-decisions-folder");
  });

  it("a tampered tools.yaml is exit 2 and says which; an unsigned one too; a folder that cannot be read is exit 2", () => {
    const dir = cleanFolder();
    appendFileSync(join(dir, ".amc", "tools.yaml"), "# edited after signing\n");
    const tampered = auditRepository(dir);
    expect([tampered.exitCode, tampered.findings]).toEqual([2, []]);
    expect(tampered.error).toContain(".amc/tools.yaml does not verify");
    rmSync(join(dir, ".amc", "tools.yaml.sig"));
    expect(auditRepository(dir).error).toContain(".amc/tools.yaml does not verify");
    const missing = auditRepository(join(dir, "no-such-folder"));
    expect([missing.exitCode, missing.error]).toEqual([2, "The folder could not be read."]);
  });

  it("a folder with no .amc at all: no tools policy, so no signed checks (critical)", () => {
    const dir = temp("amc-audit-bare-");
    expect(codes(dir)).toEqual(expect.arrayContaining(["critical:verification:no-signed-checks"]));
  });

  it("hostile file names and content reach detail escaped, on one line", () => {
    const dir = cleanFolder();
    writeFileSync(join(dir, "AGENTS.md"), "# a\n@docs/ev\u001b]0;pwned\u0007il\u202e.md\n");
    writeFileSync(join(dir, "CLAUDE.md"), "\u001b]0;pwned\u0007\n# b\r\nline\n");
    const audit = auditRepository(dir);
    expect(audit.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["instruction-file-omitted", "instruction-files-differ"]));
    for (const finding of audit.findings) {
      for (const text of [finding.detail, finding.path ?? ""]) expect(text).not.toMatch(/[\u0000-\u001f\u007f\u202e]/);
    }
    for (const line of renderAudit(audit)) expect(line).not.toMatch(/[\u0000-\u001f\u007f\u202e]/);
  });

  it("--json shape", () => {
    const dir = cleanFolder();
    signChecks(dir, false);
    trustWorkspace(dir, "command");
    const audit = auditRepository(dir);
    expect(Object.keys(audit).sort()).toEqual(["exitCode", "findings", "notes", "schemaVersion"]);
    expect(audit.schemaVersion).toBe("amc.harness-audit/v1");
    expect(Object.keys(audit.findings[0]!).sort()).toEqual(["area", "code", "detail", "level"]);
  });
});

describe("a fresh amc init --coding --kit folder (HL-35 with HL-36)", () => {
  it("initialised without a terminal (so no folder trust was recorded): no signed checks (critical) and folder not trusted", async () => {
    const dir = temp("amc-audit-kit-");
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await runStarterInit(dir, "coding");
    runStarterKit(dir, () => undefined);
    const audit = auditRepository(dir);
    expect(audit.findings.map((f) => `${f.level}:${f.area}:${f.code}`)).toEqual(["critical:verification:no-signed-checks", "recommended:scope:folder-not-trusted"]);
    expect(audit.exitCode).toBe(1);
    trustWorkspace(dir, "command");
    expect(codes(dir)).toEqual(["critical:verification:no-signed-checks"]);
  });
});

describe("the CLI (HL-36)", () => {
  const run = (dir: string, args: string[]) => spawnSync(process.execPath, [CLI, "harness", "audit", ...args],
    { cwd: dir, encoding: "utf8", env: { ...process.env } });

  it("prints one line per finding and exits 1 on a critical one; --json prints the same findings", () => {
    const dir = cleanFolder();
    signChecks(dir, false);
    trustWorkspace(dir, "command");
    const text = run(dir, []);
    expect(text.status, text.stderr).toBe(1);
    expect(text.stdout).toContain("CRITICAL");
    expect(text.stdout).toContain("no-signed-checks");
    const json = run(dir, ["--json"]);
    expect(json.status).toBe(1);
    expect((JSON.parse(json.stdout) as { findings: Array<{ code: string }> }).findings.map((f) => f.code)).toEqual(["no-signed-checks"]);
  }, 60_000);

  it("exits 2 on a tampered tools.yaml and names it", () => {
    const dir = cleanFolder();
    appendFileSync(join(dir, ".amc", "tools.yaml"), "# edited\n");
    const r = run(dir, []);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(".amc/tools.yaml does not verify");
  }, 60_000);
});
