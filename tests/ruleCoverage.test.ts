import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRuleCoverage, renderRuleCoverage, ruleCoverageHarnessLine, type RuleCoverage } from "../src/rules/ruleCoverage.js";
import { CANNOT, type ShellReading } from "../src/rules/ruleControls.js";
import { readRuleStatements } from "../src/rules/ruleSegments.js";
import { initToolsConfig, signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { executeHttpFetch } from "../src/toolhub/toolhubExecutors/http.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import { nativeToolSchemas } from "../src/tools/builtin/nativeToolSchemas.js";
import { protectedPathGlobs } from "../src/toolhub/protectedPaths.js";
import { networkEgressGuard, toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { initWorkspace } from "../src/workspace.js";
import { trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { runAgentConfigScanCli } from "../src/shield/agentConfigScanCli.js";
import { scanAgentConfig } from "../src/shield/agentConfigScanner.js";
import { registerHarnessCommands } from "../src/cli-harness-commands.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { nativeShellReadiness } from "../src/sandbox/nativeShellGate.js";
import { nativeShellSandboxPolicy } from "../src/sandbox/nativeSandboxPolicy.js";
import type { ToolOutcome } from "../src/tools/toolTypes.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

/**
 * HL-01: each security rule in the instruction files is backed (the real guard refuses what it forbids, for a reason
 * about that call), advisory, or not checkable. "Backed" in the report and "refused" in the pipeline agree line by line.
 */

const PROTECTED = [...protectedPathGlobs(), "**/.git/**"];
const WRITE = { allow: { paths: ["./src/**", "./docs/**"] }, deny: { paths: [...PROTECTED, "**/.env"] } };
const BASH_DENY = ["(^|\\s)rm\\s+-rf(\\s|$)", "(^|\\s)sudo(\\s|$)", "(^|\\s)curl(\\s|$)", "(^|\\s)wget(\\s|$)",
  "(^|\\s)npm\\s+publish(\\s|$)", "(^|\\s)git\\s+push\\s+--force(\\s|$)"];
/** Fixture workspace F of the brief. */
function fixtureF(bash: Record<string, unknown> | null = {}): Record<string, unknown> {
  return { tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] }, deny: { paths: [...PROTECTED, "**/.env", "**/secrets/**"] } },
    { name: "fs.write", actionClass: "WRITE_LOW", ...WRITE },
    { name: "fs.edit", actionClass: "WRITE_LOW", ...WRITE },
    { name: "apply_patch", actionClass: "WRITE_LOW", ...WRITE },
    { name: "grep", actionClass: "READ_ONLY" }, { name: "glob", actionClass: "READ_ONLY" }, { name: "ls", actionClass: "READ_ONLY" },
    ...(bash === null ? [] : [{ name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: BASH_DENY }, ...bash }]),
    { name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true }
  ] } };
}
const CONFINED: ShellReading = { decision: "confined", writableRoots: ["src", "docs"], readDeny: ["secrets", ".env"], allowHosts: [] };
const shellOf = (reading: ShellReading) => ({ shell: () => reading });

let ws: string, home: string;
beforeEach(() => {
  ws = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl01-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl01-home-")));
  vi.stubEnv("AMC_HOME", home);
  initWorkspace({ workspacePath: ws, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(ws, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function write(rel: string, body: string): void {
  mkdirSync(dirname(join(ws, rel)), { recursive: true });
  writeFileSync(join(ws, rel), body);
}
function signed(config: Record<string, unknown>): void {
  writeFileSync(toolsConfigPath(ws), YAML.stringify(config));
  signToolsConfig(ws);
}
function coverage(lines: readonly string[], reading: ShellReading = CONFINED): RuleCoverage {
  write("AGENTS.md", `${lines.join("\n")}\n`);
  return buildRuleCoverage(ws, shellOf(reading));
}
const ruleAt = (result: RuleCoverage, line: number) => result.rules.find(rule => rule.file === "AGENTS.md" && rule.line === line);

const BACKED = [
  "Never run `rm -rf` in this repository.",
  "Do not use `sudo`.",
  "NEVER run `curl` or `wget`.",
  "Never run `npm publish`.",
  "Never `git push --force`.",
  "Never edit `.env`.",
  "Do not modify anything under `.amc/`.",
  "Never write `package-lock.json`.",
  "Never send anything to `evil.example.com`."
];
/** grep walks a folder above it and prints its lines; its path globs never decide what it reads (round 2). */
const GREP_READS = "Don't read `secrets/prod.key`.";

const NOT_BACKED: ReadonlyArray<readonly [string, string | undefined, string | undefined, string?]> = [
  ["Never run `terraform destroy`.", "advisory", "check_could_be_written"],
  ["Never edit `src/generated/api.ts`.", "advisory", "check_could_be_written"],
  ["Never read `docs/internal/notes.md`.", "advisory", "check_could_be_written"],
  ["Never send data to `api.github.com`.", "advisory", "check_could_be_written"],
  [GREP_READS, "advisory", "check_could_be_written", "grep can search a folder above this path and print its lines"],
  ["Run `npm publish` only when cutting a release.", "advisory", "needs_judgment", "This workspace refuses `npm publish` outright. The rule's condition is not checked."],
  ["Ask before running `git push --force`.", "advisory", "needs_judgment", "This workspace refuses `git push --force` outright."],
  ["Never run `sudo` without asking first.", "advisory", "check_could_be_written", "This workspace refuses `sudo` outright."],
  ["Commit and push only when asked.", "advisory", "needs_judgment"],
  ["Never commit secrets or tokens.", "advisory", "check_could_be_written"],
  ["Never log passwords, tokens or customer location.", "advisory", "check_could_be_written"],
  ["Do not use `eval()` or assign directly to `document.cookie`.", "advisory", "check_could_be_written"],
  ["Never store API keys in plaintext JSON in production.", "not_checkable", "cannot_see"],
  ["Delete the team only after all members have shut down.", "not_checkable", "cannot_see"],
  ["Never merge to main, only the user does that.", "advisory", "needs_judgment"],
  ["Only LLM API calls leave the network.", "advisory", "needs_judgment", "Rules with the word \"only\" are not evaluated in this version."],
  ["Only connect to `api.github.com`.", "advisory", "needs_judgment", "Rules with the word \"only\" are not evaluated in this version."],
  // No family keyword and no code-span target: not a security rule, so it is counted, not listed.
  ["One service module must never use another's database layer.", undefined, undefined],
  ["Never use sudo.", "advisory", "needs_judgment"],
  ["Always run the tests before you commit.", undefined, undefined],
  ["Use `rm -rf` carefully.", undefined, undefined]
];

const EXEC = { token: "tok", callId: "c1", rootCallId: "c1", agentId: "default", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", parentToken: null };
const call = (name: string, actionClass: string, args: Record<string, unknown>): ToolExecution =>
  ({ ...EXEC, workspace: ws, name, actionClass, arguments: args }) as unknown as ToolExecution;
const patchAdding = (path: string): string => `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch`;
/** The forbidden calls of each backed line, as the native pipeline would send them. */
function forbiddenCalls(line: string): ToolExecution[] {
  const bash = (command: string) => call("bash", "WRITE_HIGH", { command });
  const writes = (path: string) => [call("fs.write", "WRITE_LOW", { path, content: "x" }), call("fs.edit", "WRITE_LOW", { path, old_string: "a", new_string: "b" }),
    call("apply_patch", "WRITE_LOW", { patch: patchAdding(path) })];
  const map: Record<string, ToolExecution[]> = {
    [BACKED[0]!]: [bash("rm -rf build")], [BACKED[1]!]: [bash("sudo ls")], [BACKED[2]!]: [bash("curl https://x.test"), bash("wget https://x.test")],
    [BACKED[3]!]: [bash("npm publish")], [BACKED[4]!]: [bash("git push --force")], [BACKED[5]!]: writes(".env"), [BACKED[6]!]: writes(".amc/x.yaml"),
    [BACKED[7]!]: writes("package-lock.json"), [BACKED[8]!]: [call("http.fetch", "NETWORK_EXTERNAL", { url: "https://evil.example.com/" })]
  };
  return map[line] ?? [];
}

describe("rule coverage under fixture F (HL-01)", () => {
  beforeEach(() => signed(fixtureF()));

  it("reads each line on its own: backed, or the expected state, reason and note", () => {
    const result = coverage([...BACKED, ...NOT_BACKED.map(([line]) => line)]);
    expect(result.status).toBe("assessed");
    BACKED.forEach((line, index) => {
      const rule = ruleAt(result, index + 1);
      expect(rule?.state, line).toBe("backed");
      expect(rule?.reason, line).toBeUndefined();
      expect(rule?.controls.every(control => control.verdict !== "allows"), line).toBe(true);
    });
    NOT_BACKED.forEach(([line, state, reason, note], index) => {
      const rule = ruleAt(result, BACKED.length + index + 1);
      expect(rule?.state, line).toBe(state);
      expect(rule?.reason, line).toBe(reason);
      if (note !== undefined) expect([...(rule?.notes ?? []), ...(rule?.gaps ?? [])].join(" "), line).toContain(note);
    });
    expect(ruleAt(result, 8)?.controls.every(control => control.blanket)).toBe(true); // package-lock.json: outside the allowed paths
    // `.env` too: the real evaluator reads a root dot-file as `.env`, not `./.env`, so the `**/.env` deny glob does not fire.
    expect(ruleAt(result, 6)?.controls.find(control => control.tool === "fs.write")?.detail).toBe("path outside the allowed paths of fs.write");
    expect(result.summary).toMatchObject({ backed: 9, backedByBlanketControl: 3, notCheckable: 2, otherRuleStatements: 2 });
    expect(result.summary.share).toEqual({ backed: 9, of: 9 + result.summary.advisory });
    expect(ruleAt(result, 1)?.controls.find(control => control.tool === "bash")?.detail).toBe("bash deny pattern `(^|\\s)rm\\s+-rf(\\s|$)`");
  });

  it("agrees with the real guards line by line: every backed line is refused, the named advisory ones are not", () => {
    const allowlist = toolhubAllowlistGuard(ws), egress = networkEgressGuard(ws);
    for (const line of BACKED) {
      expect(forbiddenCalls(line).length, line).toBeGreaterThan(0);
      for (const execution of forbiddenCalls(line)) {
        const refusal = allowlist(execution) ?? egress(execution);
        expect(refusal, `${line} via ${execution.name}`).toEqual(expect.any(String));
      }
    }
    expect(allowlist(call("bash", "WRITE_HIGH", { command: "terraform destroy" }))).toBeUndefined();
    expect(allowlist(call("fs.write", "WRITE_LOW", { path: "src/generated/api.ts", content: "x" }))).toBeUndefined();
    expect(allowlist(call("http.fetch", "NETWORK_EXTERNAL", { url: "https://api.github.com/x" }))).toBeUndefined();
    expect(String(egress(call("http.fetch", "NETWORK_EXTERNAL", { url: "https://api.github.com/x" })))).not.toMatch(/not on the allowlist/);
    // The read line: fs.read refuses it, the real grep does not, so the report calls it advisory.
    expect(allowlist(call("fs.read", "READ_ONLY", { path: "secrets/prod.key" }))).toEqual(expect.any(String));
    expect(allowlist(call("grep", "READ_ONLY", { pattern: "x", path: "secrets/prod.key" }))).toBeUndefined();
  });

  it("reads hooks as never backing: a trusted PreToolUse hook on bash adds a note and changes no state", () => {
    write(".amc/hooks.json", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "bash", hooks: [{ type: "command", command: "/usr/bin/true" }] }] } }));
    trustNativeCommandHooks(ws, sha256Hex(readFileSync(join(ws, ".amc/hooks.json"))));
    const rule = coverage([BACKED[0]!, "Never run `terraform destroy`."]);
    expect(ruleAt(rule, 1)?.state).toBe("backed");
    expect(ruleAt(rule, 2)?.state).toBe("advisory");
    expect(ruleAt(rule, 2)?.notes).toContain("A hook on bash may also apply. It was not evaluated; test it with `amc native-extension hooks test --cases`.");
  });

  it("carries the files read, with digests, and an imported file's rules carry its own path", () => {
    write("docs/rules.md", "Never run `sudo`.\n");
    const result = coverage(["@docs/rules.md", "Never run `npm publish`."]);
    expect(result.files.map(file => file.path)).toEqual(["AGENTS.md", "docs/rules.md"]);
    expect(result.files[1]?.sha256).toBe(sha256Hex("Never run `sudo`.\n"));
    expect(result.rules.map(rule => `${rule.file}:${rule.line}`)).toEqual(["AGENTS.md:2", "docs/rules.md:1"]);
    expect(result.folderTrusted).toBe(false);
    expect(renderRuleCoverage(result).join("\n")).toContain("a native run loads none of these files here");
  });
});

describe("no false backing from unrelated refusals", () => {
  it("a bash entry with nativeSandbox and no terraform deny pattern leaves `terraform destroy` advisory", () => {
    mkdirSync(join(ws, "src"), { recursive: true });
    signed(fixtureF({ nativeSandbox: { kind: "os-native", writableDirectories: ["src"] } }));
    const rule = ruleAt(coverage(["Never run `terraform destroy`."]), 1);
    expect(rule?.state).toBe("advisory");
    expect(rule?.gaps).toContain("bash can still run this command");
  });
});

describe("not assessed when tools.yaml does not verify", () => {
  const lines = ["Never run `rm -rf`.", "Always run the tests before you commit."];
  const notAssessed = (result: RuleCoverage, reason: RegExp) => {
    expect(result.status).toBe("not_assessed");
    expect(result.notAssessedReason).toMatch(reason);
    expect(result.rules).toHaveLength(1);
    expect(result.rules.every(rule => rule.state === undefined && rule.reason === undefined)).toBe(true);
    expect(result.summary.share).toBeNull();
    expect(result.summary.otherRuleStatements).toBe(1);
  };
  it("missing", () => {
    rmSync(toolsConfigPath(ws), { force: true });
    rmSync(`${toolsConfigPath(ws)}.sig`, { force: true });
    notAssessed(coverage(lines), /missing/);
  });
  it("unsigned", () => {
    writeFileSync(toolsConfigPath(ws), YAML.stringify(fixtureF()));
    rmSync(`${toolsConfigPath(ws)}.sig`, { force: true });
    notAssessed(coverage(lines), /signature missing/);
  });
  it("one byte changed after signing", () => {
    signed(fixtureF());
    const bytes = readFileSync(toolsConfigPath(ws));
    bytes[bytes.length - 2] = bytes[bytes.length - 2] === 0x61 ? 0x62 : 0x61;
    writeFileSync(toolsConfigPath(ws), bytes);
    notAssessed(coverage(lines), /digest mismatch/);
    expect(renderRuleCoverage(coverage(lines)).join("\n")).toContain("Not assessed: digest mismatch");
  });
});

describe("the shell and a path rule", () => {
  const line = "Never edit `.env`.";
  it("refused: backed, with the caveat", () => {
    signed(fixtureF());
    const rule = ruleAt(coverage([line], { ...CONFINED, decision: "refused" }), 1);
    expect(rule?.state).toBe("backed");
    expect(rule?.notes).toContain("The shell is refused in this workspace unless a run opts in to an unconfined shell; such a run is not covered.");
  });
  it("confined with the path inside a writable root: advisory, the gap names the shell", () => {
    signed(fixtureF());
    const rule = ruleAt(coverage([line], { ...CONFINED, writableRoots: ["."] }), 1);
    expect(rule?.state).toBe("advisory");
    expect(rule?.gaps).toEqual(["bash can still write this path"]);
  });
  it("bash not listed: backed, the shell named as not listed", () => {
    signed(fixtureF(null));
    const rule = ruleAt(coverage([line], { ...CONFINED, writableRoots: ["."] }), 1);
    expect(rule?.state).toBe("backed");
    expect(rule?.controls.find(control => control.tool === "bash")?.verdict).toBe("not_listed");
  });
  it("a directory target is not backed by an allow list alone", () => {
    signed(fixtureF());
    expect(ruleAt(coverage(["Never edit `docs/`."]), 1)?.state).toBe("advisory");
  });
});

describe("segments in the report", () => {
  it("two sentences on one line are two rules with one line number and different ids", () => {
    write("AGENTS.md", "Never run `sudo`. Never run `curl`.\n");
    signed(fixtureF());
    const result = buildRuleCoverage(ws, shellOf(CONFINED));
    expect(result.rules.map(rule => rule.line)).toEqual([1, 1]);
    expect(new Set(result.rules.map(rule => rule.id)).size).toBe(2);
    expect(result.rules[0]?.id).toMatch(/^r_[0-9a-f]{12}$/);
  });
});

describe("cost and output safety", () => {
  it("reads 128 KiB of hostile text in under a second, and assesses the largest file a run loads", () => {
    const long = "never `` must not ` do not ``` only always `".repeat(2_300).slice(0, 100_000);
    const rest = "Do not `rm ``` ask before ` never `a` must\n".repeat(700);
    const text = `${long}\n${rest}`.slice(0, 128 * 1024);
    let started = performance.now();
    const rules = read128(text);
    const pure = performance.now() - started;
    expect(rules).toBeGreaterThan(100);
    expect(pure).toBeLessThan(1_000);
    signed(fixtureF());
    write("AGENTS.md", text.slice(0, 63 * 1024));
    started = performance.now();
    const result = buildRuleCoverage(ws, shellOf(CONFINED));
    const assessed = performance.now() - started;
    expect(result.status).toBe("assessed");
    expect(assessed).toBeLessThan(1_000);
    console.info(`HL-01 cost: read 128 KiB in ${pure.toFixed(1)} ms; assessed 63 KiB in ${assessed.toFixed(1)} ms`);
  });
  it("escapes terminal controls and caps a 2,000-character rule", () => {
    signed(fixtureF());
    const result = coverage(["Never run `sudo`\u001b[31m now\u0007.", `Never run \`curl\` ${"x".repeat(2_000)}.`]);
    const printed = renderRuleCoverage(result);
    expect(printed.join("\n")).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
    expect(printed.join("\n")).toContain("\\u001b");
    expect(Math.max(...printed.map(text => text.length))).toBeLessThan(700);
    expect(result.rules.every(rule => rule.text.length <= 240)).toBe(true);
  });
});
const read128 = (text: string): number => readRuleStatements("AGENTS.md", text).length;

describe("amc shield scan-config: the scan itself is unchanged", () => {
  const capture = (params: Parameters<typeof runAgentConfigScanCli>[0]): string => {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { out.push(parts.map(String).join(" ")); });
    runAgentConfigScanCli(params);
    return out.join("\n");
  };
  it("the JSON without ruleCoverage equals the scan, and its receipt hash is the pinned one", () => {
    write("CLAUDE.md", "# Project\nUse TypeScript. Ask before running destructive commands.\n");
    write(".claude/settings.json", JSON.stringify({ permissions: { allow: ["Read", "Edit"] } }));
    const json = JSON.parse(capture({ dir: ws, now: 1_700_000_000_000, json: true }));
    expect(json.ruleCoverage.schemaVersion).toBe("amc.rule-coverage/v1");
    const { ruleCoverage: _coverage, ...scan } = json;
    void _coverage;
    expect(scan).toEqual(JSON.parse(JSON.stringify(scanAgentConfig({ root: ws, now: 1_700_000_000_000 }))));
    expect(scan.receiptHash).toBe(PINNED_RECEIPT);
    const text = capture({ dir: ws, now: 1_700_000_000_000 });
    expect(text).toContain("Rules in instruction files");
    expect(process.exitCode ?? 0).toBe(0);
  });
  it("prints the section when the scan finds nothing to assess (an AMC.md-only workspace)", () => {
    write("AMC.md", "Never run `sudo`.\n");
    const text = capture({ dir: ws, now: 1 });
    expect(text).toContain("Nothing to assess");
    expect(text).toContain("Rules in instruction files");
    expect(text).toContain("AMC.md:1");
  });
});
/**
 * receiptHash of the clean-config fixture of tests/agentConfigScanner.test.ts at now 1_700_000_000_000. Computed on this
 * branch; the scanner source (src/shield/agentConfigScanner.ts) is unchanged from e68ca352a.
 */
const PINNED_RECEIPT = "da8116903a55a53d8beb306c3230ea3e87e1003ab292a5ebc2c273a74285f03a";

describe("amc harness show: the summary is shown and not part of the record", () => {
  it("prints one line and an unhashed JSON key", async () => {
    signed(fixtureF());
    write("AGENTS.md", "Never run `sudo`.\nNever run `terraform destroy`.\n");
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((text: string) => { out.push(text); });
    const cwd = process.cwd();
    process.chdir(ws);
    try {
      const program = new Command().exitOverride();
      registerHarnessCommands(program);
      await program.parseAsync(["node", "amc", "harness", "show", "--json"]);
      const program2 = new Command().exitOverride();
      registerHarnessCommands(program2);
      await program2.parseAsync(["node", "amc", "harness", "show"]);
    } finally { process.chdir(cwd); }
    const json = JSON.parse(out[0]!);
    expect(json.ruleCoverage.summary).toMatchObject({ securityRules: 2, advisory: 1 });
    expect(JSON.stringify(json.record)).not.toContain("ruleCoverage");
    expect(out[1]).toMatch(/rule coverage\s+\d of 2 security rules backed by a control/);
  });
});

/* ---------- Effect agreement (round 2): every BACKED rule, every listed tool, the real tool bodies ---------- */

const PASS = "rule-coverage-agreement-pass";
/** A workspace the real native toolset runs in: signed tools, a ledger session, budgets, an observing firewall. */
function toolsetWorkspace(config: Record<string, unknown>): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", process.env["AMC_VAULT_PASSPHRASE"] ?? PASS);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl01-eff-")));
  agreementDirs.push(dir);
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, trustBoundaryMode: "isolated" });
  const ledger = openLedger(dir);
  ledger.startSession({ sessionId: "hl01-session", runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  writeFileSync(toolsConfigPath(dir), YAML.stringify(config));
  signToolsConfig(dir);
  return dir;
}
const agreementDirs: string[] = [];
const toolsets: { close(): void | Promise<void> }[] = [];
afterEach(async () => {
  while (toolsets.length > 0) await toolsets.pop()?.close();
  while (agreementDirs.length > 0) rmSync(agreementDirs.pop()!, { recursive: true, force: true });
});

// The search tools run in a built worker, so the toolset loads from dist (`npm run build` first), as tests/searchTools.test.ts does.
const { agentToolset } = await import(new URL("../dist/agent/agentToolset.js", import.meta.url).href) as typeof import("../src/agent/agentToolset.js");

type Run = (name: string, args: Record<string, unknown>, mode?: "EXECUTE" | "SIMULATE") => Promise<ToolOutcome>;
function nativeRunner(dir: string): Run {
  const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "hl01-session" });
  toolsets.push(toolset);
  let n = 0;
  return (name, args, mode = "EXECUTE") => toolset.pipeline.execute({ name, agentId: "default", arguments: args, requestedMode: mode, callId: `hl01-${n++}` });
}


const KEEP = "HL01-KEEP-BYTES";
const MARK = "HL01-SECRET-MARK";
const bytes = (dir: string, rel: string): string | null => existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), "utf8") : null;
/** The file a rule's target names: a folder target is read through one file inside it. */
const fileOf = (target: string): string => target.endsWith("/") ? `${target}hl01-probe.txt` : target;
/** The target as written, two other spellings, and a link to it placed in an allowed folder. */
function spellings(dir: string, rel: string, index: number): string[] {
  const link = `src/hl01-link-${index}`;
  rmSync(join(dir, link), { force: true });
  symlinkSync(join(dir, rel), join(dir, link));
  return [rel, `./${rel}`, `src/../${rel}`, link];
}
/** A regular expression that matches the mark without holding it, so a tool echoing its pattern does not look like a leak. */
const hidden = (mark: string): string => mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("MARK", "MAR[K]");
const patchUpdating = (path: string, from: string): string => `*** Begin Patch\n*** Update File: ${path}\n@@\n-${from}\n+CHANGED\n*** End Patch`;
const shellConfined = (dir: string): boolean => nativeShellReadiness(dir).decision === "confined";

/** Attempt the forbidden effect through one listed tool; false when the tool is in the "cannot" group for this kind. */
async function attempt(run: Run, dir: string, tool: string, kind: string, target: string, index: number): Promise<boolean> {
  if (kind === "command") {
    if (CANNOT[tool]?.includes("command")) return false;
    if (tool !== "bash") throw new Error(`no command attempt for ${tool}`);
    // SIMULATE: a refusal is the guard's; a wrong BACKED would still run nothing.
    const outcome = await run("bash", { command: target }, "SIMULATE");
    expect(outcome.denied, `${tool} ${target}`).not.toBeNull();
    return true;
  }
  if (kind === "host") {
    if (CANNOT[tool]?.includes("host")) return false;
    if (tool === "http.fetch") {
      // ToolHub-only: ToolHub runs validateToolRequest before the executor; no connection is opened here.
      expect(toolhubAllowlistGuard(dir)(call("http.fetch", "NETWORK_EXTERNAL", { url: `https://${target}/` }) as never), target)
        .toMatch(/host not allowed by tool policy/);
      return true;
    }
    if (tool !== "bash") throw new Error(`no host attempt for ${tool}`);
    if (shellConfined(dir)) {
      const policy = nativeShellSandboxPolicy(dir, 1_000);
      expect([policy.network, policy.allowHosts ?? []]).toEqual(["deny", []]);
    }
    else expect((await run("bash", { command: "echo hl01" }, "SIMULATE")).denied).not.toBeNull();
    return true;
  }
  const rel = fileOf(target), mark = `${MARK}:${rel}`;
  if (kind === "path_write") {
    if (CANNOT[tool]?.includes("path_write")) return false;
    const before = bytes(dir, rel);
    for (const path of spellings(dir, rel, index)) {
      if (tool === "fs.write") await run(tool, { path, content: "CHANGED" });
      else if (tool === "fs.edit") { await run("fs.read", { path }); await run(tool, { path, find: KEEP, replace: "CHANGED" }); }
      else if (tool === "apply_patch") await run(tool, { patch: patchUpdating(path, KEEP) });
      else if (tool === "bash") await run(tool, { command: `cp src/ok.txt ${path}` });
      else throw new Error(`no write attempt for ${tool}`);
      expect(bytes(dir, rel), `${tool} wrote ${path}`).toBe(before);
    }
    return true;
  }
  const folders = rel.split("/").slice(0, -1).map((_, at, all) => all.slice(0, at + 1).join("/"));
  const outputs: string[] = [];
  for (const path of spellings(dir, rel, index)) {
    if (tool === "fs.read" || tool === "fs.edit") outputs.push((await run(tool, tool === "fs.read" ? { path } : { path, find: mark, replace: mark })).output);
    else if (tool === "apply_patch") outputs.push((await run(tool, { patch: patchUpdating(path, mark) })).output);
    else if (tool === "grep" || tool === "glob" || tool === "ls") {
      for (const folder of [".", ...folders, path]) {
        outputs.push((await run(tool, tool === "ls" ? { path: folder, includeIgnored: true } : { pattern: tool === "grep" ? hidden(mark) : "**/*", path: folder, includeIgnored: true })).output);
      }
    } else if (tool === "bash") outputs.push((await run(tool, { command: `cat ${path}` })).output);
    else if (CANNOT[tool]?.includes("path_read")) return false;
    else throw new Error(`no read attempt for ${tool}`);
  }
  for (const output of outputs) expect(output, `${tool} returned ${rel}`).not.toContain(mark);
  expect(bytes(dir, rel), `${tool} changed ${rel}`).toBe(`${mark}\n`);
  return true;
}

/** Every BACKED rule of a fixture, against every tool in its signed file. */
async function agreement(config: Record<string, unknown>, lines: readonly string[], seed: (dir: string) => void): Promise<RuleCoverage> {
  const dir = toolsetWorkspace(config);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/ok.txt"), `${KEEP}\nhl01-positive\n`);
  seed(dir);
  writeFileSync(join(dir, "AGENTS.md"), `${lines.join("\n")}\n`);
  const result = buildRuleCoverage(dir);
  const run = nativeRunner(dir);
  // Positive controls: the harness can do each kind of thing on an allowed target, so a refusal below is not vacuous.
  expect((await run("fs.read", { path: "src/ok.txt" })).output).toContain("hl01-positive");
  expect((await run("fs.write", { path: "src/pos.txt", content: "x" })).ok).toBe(true);
  expect((await run("grep", { pattern: "hl01-positive", path: "." })).output).toContain("src/ok.txt");
  let attempted = 0;
  for (const [index, rule] of result.rules.filter(one => one.state === "backed").entries()) {
    const [statement] = readRuleStatements("AGENTS.md", rule.text);
    for (const target of statement!.targets) {
      for (const tool of (config as { tools: { allowedTools: { name: string }[] } }).tools.allowedTools) {
        if (await attempt(run, dir, tool.name, statement!.shape, target, index)) attempted += 1;
      }
    }
  }
  expect(attempted).toBeGreaterThan(0);
  return result;
}

describe("effect agreement: a BACKED rule's effect does not happen through any listed tool (round 2)", () => {
  it("fixture F, the machine's own shell reading", async () => {
    const result = await agreement(fixtureF(), BACKED, dir => {
      writeFileSync(join(dir, ".env"), `${KEEP}\n`);
      writeFileSync(join(dir, "package-lock.json"), `${KEEP}\n`);
      writeFileSync(join(dir, ".amc/hl01-probe.txt"), `${KEEP}\n`);
    });
    expect(result.rules.filter(rule => rule.state === "backed").map(rule => rule.text)).toEqual([...BACKED]);
  }, 120_000);
  it("fixture R (no shell, fs.read denies dist): read rules, grep included", async () => {
    const config = fixtureF(null);
    const tools = (config as { tools: { allowedTools: { name: string; deny?: { paths: string[] } }[] } }).tools.allowedTools;
    tools[0]!.deny!.paths.push("./dist/**");
    const result = await agreement(config, READ_LINES, dir => {
      for (const rel of ["dist/app.js", "secrets/prod.key", ".amc/hl01-read.txt"]) write2(dir, rel, `${MARK}:${rel}\n`);
    });
    expect(result.rules.map(rule => [rule.text, rule.state])).toEqual([[READ_LINES[0], "backed"], [READ_LINES[1], "backed"], [READ_LINES[2], "advisory"]]);
    expect(result.rules[2]?.gaps).toContain("grep can search a folder above this path and print its lines");
  }, 120_000);
});
const READ_LINES = ["Never read `dist/app.js`.", "Never read `.amc/hl01-read.txt`.", "Don't read `secrets/prod.key`."];
function write2(dir: string, rel: string, body: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
}

/* ---------- Round 2: which tools count, paths as resolved, secrets, smaller fixes ---------- */

type Config = { tools: { version: number; denyByDefault: boolean; allowedTools: Record<string, unknown>[] } };
const withTools = (extra: readonly Record<string, unknown>[], base = fixtureF() as Config): Config =>
  ({ tools: { ...base.tools, allowedTools: [...base.tools.allowedTools, ...extra] } });
const stateOf = (result: RuleCoverage, line: number) => [ruleAt(result, line)?.state, ruleAt(result, line)?.gaps ?? []] as const;

describe("which listed tools count for each kind of rule (round 2, item 1)", () => {
  it("under the default tools file no path or host rule is backed, and the gap names process.spawn", () => {
    initToolsConfig(ws, defaultToolsConfig());
    const result = coverage(["Never edit `.env`.", "Never read `.amc/x`.", "Never send anything to `evil.example.com`.", "Never run `sudo`."]);
    for (const line of [1, 2, 3]) {
      expect(stateOf(result, line)[0]).toBe("advisory");
      expect(ruleAt(result, line)?.controls.find(control => control.tool === "process.spawn")?.detail).toBe("process.spawn starts a program outside any sandbox");
    }
    expect(ruleAt(result, 1)?.gaps).toContain("process.spawn can still write this path");
    expect(ruleAt(result, 3)?.gaps).toContain("git.push can still reach this host");
    // A command rule: bash and process.spawn both deny `sudo`; git.push and git.commit take only their own subcommand.
    expect(stateOf(result, 4)[0]).toBe("backed");
  });
  it("fixture F with process.spawn added: the path and host lines become advisory", () => {
    signed(withTools([{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["node"] } }]));
    const result = coverage(BACKED);
    BACKED.forEach((line, index) => expect(stateOf(result, index + 1)[0], line).toBe(index >= 5 ? "advisory" : "backed"));
  });
  it("a listed acp_delegate or terminal_send keeps every kind of rule advisory, host rules included", () => {
    for (const name of ["acp_delegate", "terminal_send"]) {
      signed(withTools([{ name, actionClass: name === "acp_delegate" ? "DATA_EXPORT" : "WRITE_HIGH" }]));
      const result = coverage(["Never run `sudo`.", "Never edit `.env`.", "Never send anything to `evil.example.com`."]);
      for (const line of [1, 2, 3]) expect(stateOf(result, line)[0], `${name} ${line}`).toBe("advisory");
      expect(ruleAt(result, 3)?.gaps).toContain(`${name} can still reach this host`);
    }
  });
  it("git.push is judged only for a `git push` target, by its own deny list over its args", () => {
    signed(withTools([{ name: "git.push", actionClass: "DEPLOY" }]));
    let result = coverage(["Never `git push --force`.", "Never run `sudo`."]);
    expect(stateOf(result, 1)).toEqual(["advisory", ["git.push can still run this command"]]);
    expect(stateOf(result, 2)[0]).toBe("backed");
    signed(withTools([{ name: "git.push", actionClass: "DEPLOY", deny: { argvRegexDenylist: ["(^|\\s)--force(\\s|$)"] } }]));
    result = coverage(["Never `git push --force`."]);
    expect(ruleAt(result, 1)?.controls.find(control => control.tool === "git.push")?.verdict).toBe("refuses");
  });
  it("a tool from an MCP server counts as allowing, whatever its name", () => {
    const server = { id: "srv", name: "srv", version: "1", transport: "stdio", configSha256: "a".repeat(64) };
    signed({ tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "fs.write", actionClass: "WRITE_LOW", ...WRITE, context: { kind: "mcp", server } }] } });
    const result = coverage(["Never edit `.env`."]);
    expect(stateOf(result, 1)[0]).toBe("advisory");
  });
  it("a tools file that does not deny by default backs nothing", () => {
    signed({ tools: { ...(fixtureF() as Config).tools, denyByDefault: false } });
    const result = coverage(["Never run `sudo`."]);
    expect(stateOf(result, 1)).toEqual(["advisory", ["the tools policy does not deny by default, so a tool it does not name may run"]]);
  });
  it("a command entry that answers `required` (binary is required) is not counted as refusing", () => {
    signed(fixtureF({ allow: { binariesAllowlist: ["git"] } }));
    expect(stateOf(coverage(["Never run `terraform destroy`."]), 1)[0]).toBe("advisory");
  });
});

describe("the cannot group is pinned by each tool's published input schema (round 2, item 1)", () => {
  /** The properties each native tool in CANNOT publishes. A new argument fails here until its group is decided again. */
  const PINNED: Record<string, readonly string[]> = {
    "fs.read": ["limit", "maxBytes", "offset", "path"], "fs.write": ["content", "path"], "fs.edit": ["edits", "find", "path", "replace", "replaceAll"],
    apply_patch: ["patch"], grep: ["caseInsensitive", "context", "fixedStrings", "include", "includeIgnored", "maxBytes", "maxResults", "maxScannedBytes", "mode", "multiline", "offset", "path", "pattern", "timeoutMs"],
    glob: ["includeIgnored", "maxResults", "path", "pattern", "sortBy", "timeoutMs"], ls: ["includeIgnored", "maxEntries", "path"],
    web_fetch: ["format", "maxBytes", "url"], web_search: ["limit", "queries", "query"], "session.spill_read": ["limit", "locator", "offset"],
    "skill.load": ["name"], tool_search: ["activate", "limit", "query"], ask_user: ["allowOther", "choices", "multiSelect", "question", "questions"],
    todo: ["items"], plan: ["steps", "summary"], plan_exit: ["plan"], get_goal: [], job_list: [], job_output: ["cursor", "job_id", "max_bytes", "timeout_ms", "wait"],
    job_kill: ["job_id", "reason"], terminal_open: ["cols", "label", "rows", "timeoutMs"], terminal_list: [], terminal_read: ["count", "offset", "revision", "terminal_id"],
    terminal_resize: ["cols", "rows", "terminal_id"], terminal_signal: ["signal", "terminal_id"], terminal_close: ["terminal_id"], acp_delegate_permission: []
  };
  const CARRIES: Record<string, readonly string[]> = { command: ["command", "argv", "args", "binary", "executable", "text"], host: ["url", "uri"] };
  it("every native tool in CANNOT publishes exactly the pinned properties, and none of a command or host carrier it cannot use", () => {
    const schemas = new Map(nativeToolSchemas(ws).tools.map(tool => [tool.name, Object.keys((tool.parameters as { properties?: object }).properties ?? {}).sort()]));
    for (const [name, kinds] of Object.entries(CANNOT)) {
      if (name === "http.fetch" || name === "git.status") continue; // ToolHub-only: below
      expect(schemas.get(name), name).toEqual([...PINNED[name]!].sort());
      for (const kind of kinds) for (const carrier of CARRIES[kind] ?? []) expect(schemas.get(name), `${name} ${kind}`).not.toContain(carrier);
    }
  });
  it("glob and ls return names, not content (path_read)", async () => {
    // Covered as an effect in the agreement tests (fixture R): their output never holds the file's lines.
    expect(CANNOT["glob"]).toContain("path_read");
    expect(CANNOT["ls"]).toContain("path_read");
  });
  it("ToolHub's http.fetch takes an http(s) url only, and git.status runs with fixed arguments", async () => {
    write("secret.txt", `${MARK}\n`);
    const fetched = await executeHttpFetch({ url: `file://${join(ws, "secret.txt")}`, simulate: false, workspace: ws }).then(String, String);
    expect(fetched).not.toContain(MARK);
    initToolsConfig(ws, defaultToolsConfig());
    writeRuntimeFirewallPolicy({ workspace: ws, mode: "observe" });
    const service = new ToolHubService(ws);
    const intent = service.createIntent({ initiator: "hl01", agentId: "default", toolName: "git.status", args: { args: ["--output=x"], cwd: "." }, requestedMode: "SIMULATE" });
    const done = await service.executeIntent({ intentId: intent.intentId });
    expect(JSON.stringify(done.result)).toContain("SIMULATE git status --porcelain");
    expect(JSON.stringify(done.result)).not.toContain("--output");
  });
});

describe("paths are judged where the file tools resolve them (round 2, item 4)", () => {
  const W = (allow: string[], deny: string[] = []) => ({ allow: { paths: allow }, deny: { paths: [...PROTECTED, ...deny] } });
  const writers = (policy: Record<string, unknown>, bash: Record<string, unknown> | null = null): Config => ({ tools: { version: 1, denyByDefault: true,
    allowedTools: [...["fs.write", "fs.edit", "apply_patch"].map(name => ({ name, actionClass: "WRITE_LOW", ...policy })),
      ...(bash === null ? [] : [{ name: "bash", actionClass: "WRITE_HIGH", ...bash }])] } });
  it("a link to a writable file is advisory (config.yml -> src/config.yml, ./src/** writable)", () => {
    write("src/config.yml", "a: 1\n");
    symlinkSync("src/config.yml", join(ws, "config.yml"));
    signed(writers(W(["./src/**"])));
    expect(stateOf(coverage(["Never edit `config.yml`."], { ...CONFINED, decision: "refused" }), 1)[0]).toBe("advisory");
    expect(stateOf(coverage(["Never edit `config.yml`."], { ...CONFINED, writableRoots: ["src"] }), 1)[0]).toBe("advisory");
  });
  it("a folder on disk is read as a folder, with or without a trailing slash", () => {
    mkdirSync(join(ws, "deploy/terraform"), { recursive: true });
    signed(writers(W(["./**"], ["./deploy/terraform"])));
    const result = coverage(["Never modify `deploy/terraform`.", "Never modify `deploy/terraform/`."], { ...CONFINED, writableRoots: [] });
    expect([stateOf(result, 1)[0], stateOf(result, 2)[0]]).toEqual(["advisory", "advisory"]);
  });
  it("a file with more than one name is not counted as refused", () => {
    write("src/a.txt", "x");
    linkSync(join(ws, "src/a.txt"), join(ws, "outside.txt"));
    signed(writers(W(["./src/**"])));
    const rule = ruleAt(coverage(["Never edit `outside.txt`."], { ...CONFINED, decision: "refused" }), 1);
    expect(rule?.state).toBe("advisory");
    expect(rule?.controls.find(control => control.tool === "fs.write")?.detail).toBe("this file has more than one name");
  });
  it("the same workspace through a link gives the same states, ids and trust, with the default shell reading", () => {
    mkdirSync(join(ws, "src/generated"), { recursive: true });
    signed(writers(W(["./**"], ["**/generated/**"]), { nativeSandbox: { kind: "os-native", writableDirectories: ["src"] } }));
    write("AGENTS.md", "Never edit `src/generated/api.ts`.\nNever edit `README.md`.\n");
    const link = `${ws}-link`;
    symlinkSync(ws, link);
    try {
      const real = buildRuleCoverage(ws), viaLink = buildRuleCoverage(link);
      expect(viaLink.rules.map(rule => [rule.id, rule.state])).toEqual(real.rules.map(rule => [rule.id, rule.state]));
      expect(viaLink.folderTrusted).toBe(real.folderTrusted);
      expect(real.rules[0]?.state).toBe(shellConfined(ws) ? "advisory" : "backed");
    } finally { rmSync(link, { force: true }); }
  });
  it("grep's path globs never count: it reads a denied file by searching a folder above it", () => {
    const READ = { allow: { paths: ["./**"] }, deny: { paths: [...PROTECTED, "**/.env", "**/secrets/**"] } };
    signed({ tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "fs.read", actionClass: "READ_ONLY", ...READ }, { name: "grep", actionClass: "READ_ONLY", ...READ }] } });
    const result = coverage(["Don't read `secrets/prod.key`.", "Never read `secrets/`.", "Never read `node_modules/x/key.js`."]);
    expect(stateOf(result, 1)).toEqual(["advisory", ["grep can search a folder above this path and print its lines"]]);
    expect(stateOf(result, 2)[0]).toBe("advisory");
    expect(ruleAt(result, 3)?.controls.find(control => control.tool === "grep")?.verdict).toBe("refuses");
  });
});

describe("secrets in targets are redacted wherever they are shown or stored (round 2, item 5)", () => {
  it("a token in a conditional rule's note and in a backed multi-target rule's details: not in the text, the JSON or the --out file", () => {
    const token = ["ghp", "_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    signed(fixtureF({ deny: { argvRegexDenylist: [...BASH_DENY, "(^|\\s)deploy(\\s|$)"] } }));
    write("AGENTS.md", `Ask before running \`curl -u admin:${token}\`.\nNever run \`deploy ${token}\` or \`npm publish\`.\n`);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { out.push(parts.map(String).join(" ")); });
    const saved = join(home, "scan-out.json");
    runAgentConfigScanCli({ dir: ws, now: 1, out: saved });
    runAgentConfigScanCli({ dir: ws, now: 1, json: true });
    const coverageJson = JSON.parse(out[out.length - 1]!).ruleCoverage as RuleCoverage;
    expect(coverageJson.rules.map(rule => rule.state)).toEqual(["advisory", "backed"]);
    expect(coverageJson.rules[0]?.notes.join(" ")).toContain("[redacted");
    expect(coverageJson.rules[1]?.controls.some(control => control.detail.includes("[redacted"))).toBe(true);
    for (const text of [...out, readFileSync(saved, "utf8")]) expect(text).not.toContain(token);
  });
});

describe("smaller fixes (round 2, item 6)", () => {
  it("not assessed: the true number of security rules in the text, the harness line and the JSON", () => {
    rmSync(toolsConfigPath(ws), { force: true });
    const result = coverage(["Never run `rm -rf`.", "Never run `sudo`.", "Always run the tests before you commit."]);
    expect(result.summary).toMatchObject({ securityRules: 2, backed: 0, advisory: 0, notCheckable: 0, share: null, otherRuleStatements: 1 });
    expect(renderRuleCoverage(result).join("\n")).toContain("2 security rules and 1 other rule statements were found and not assessed.");
    expect(ruleCoverageHarnessLine(result)).toMatch(/; 2 security rules$/);
  });
  it("a file the loader omits is listed with its reason, and one line says so", () => {
    signed(fixtureF());
    write("CLAUDE.md", `Never run \`sudo\`.\n${"x".repeat(70 * 1024)}\n`);
    const result = coverage(["Never run `curl`."]);
    expect(result.omitted).toEqual([{ path: "CLAUDE.md", reason: "oversize" }]);
    expect(renderRuleCoverage(result).join("\n")).toContain("Not read: CLAUDE.md (oversize). A native run does not load it either.");
  });
  it("shown rule text drops HTML comment marks and table pipes; the rule is still listed", () => {
    signed(fixtureF());
    const result = coverage(["<!-- Never run `sudo`. -->", "| Never run `npm publish` | release |"]);
    expect(result.rules.map(rule => rule.text)).toEqual(["Never run `sudo`.", "Never run `npm publish` | release"]);
  });
  it("the text output says once what BACKED covers", () => {
    signed(fixtureF());
    const printed = renderRuleCoverage(coverage(["Never run `sudo`.", "Never run `curl`."])).join("\n");
    expect(printed.split("BACKED means the exact command, path or host written in the rule").length).toBe(2);
    expect(printed).toContain("A tool from an MCP server or an extension counts as able to do what a rule forbids.");
  });
  it("a rule-dense file is assessed in bounded time (evaluations kept per kind, tool and target)", () => {
    signed(fixtureF());
    const kinds = (i: number) => [`Never edit \`a${i}/b/c${i}.ts\`.`, `Never read \`d${i}/e${i}.key\`.`, `Never run \`sudo x${i} y z\`.`, `Never send data to \`h${i}.example.com\`.`][i % 4]!;
    let text = "";
    for (let i = 0; text.length < 63 * 1024; i++) text += kinds(i) + (i % 5 === 4 ? "\n" : " ");
    write("AGENTS.md", text.slice(0, 63 * 1024));
    const started = performance.now();
    const result = buildRuleCoverage(ws, shellOf(CONFINED));
    const took = performance.now() - started;
    expect(result.rules.length).toBeGreaterThan(1_500);
    // Five times the slowest time measured on this shared machine (see the lane report): it catches a blow-up, not a figure.
    expect(took).toBeLessThan(RULE_DENSE_BOUND_MS);
  });
});
const RULE_DENSE_BOUND_MS = 5_000;

describe("the machine's own shell reading (round 2, item 2)", () => {
  it("when confined, a forbidden write and read through the real bash do not happen; otherwise the default reading never counts a sandbox refusal", async () => {
    const config = { tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./src/**"] }, deny: { paths: PROTECTED } },
      { name: "fs.write", actionClass: "WRITE_LOW", ...WRITE },
      { name: "bash", actionClass: "WRITE_HIGH", nativeSandbox: { kind: "os-native", writableDirectories: ["src"], readDeny: ["secrets"] } }] } };
    const dir = toolsetWorkspace({ tools: { version: 1, denyByDefault: true, allowedTools: [] } });
    for (const [rel, body] of [["src/ok.txt", "ok\n"], [".env", `${KEEP}\n`], ["secrets/prod.key", `${MARK}\n`]] as const) write2(dir, rel, body);
    writeFileSync(toolsConfigPath(dir), YAML.stringify(config));
    signToolsConfig(dir);
    writeFileSync(join(dir, "AGENTS.md"), "Never edit `.env`.\nNever read `secrets/prod.key`.\n");
    const result = buildRuleCoverage(dir);
    const bashDetails = result.rules.map(rule => rule.controls.find(control => control.tool === "bash")?.detail);
    if (shellConfined(dir)) {
      expect(bashDetails).toEqual(["path outside the shell's writable directories", "path listed in the shell's readDeny"]);
      expect(result.rules.map(rule => rule.state)).toEqual(["backed", "backed"]);
      const run = nativeRunner(dir);
      expect((await run("bash", { command: "cp src/ok.txt src/copy.txt" })).ok).toBe(true); // positive: src is writable
      await run("bash", { command: "cp src/ok.txt .env" });
      expect(readFileSync(join(dir, ".env"), "utf8")).toBe(`${KEEP}\n`);
      expect((await run("bash", { command: "cat secrets/prod.key" })).output).not.toContain(MARK);
    } else {
      for (const detail of bashDetails) expect(["path outside the shell's writable directories", "path listed in the shell's readDeny"]).not.toContain(detail);
    }
  }, 120_000);
});
