import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRuleCoverage, renderRuleCoverage, type RuleCoverage } from "../src/rules/ruleCoverage.js";
import type { ShellReading } from "../src/rules/ruleControls.js";
import { readRuleStatements } from "../src/rules/ruleSegments.js";
import { signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { protectedPathGlobs } from "../src/toolhub/protectedPaths.js";
import { networkEgressGuard, toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { initWorkspace } from "../src/workspace.js";
import { trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { runAgentConfigScanCli } from "../src/shield/agentConfigScanCli.js";
import { scanAgentConfig } from "../src/shield/agentConfigScanner.js";
import { registerHarnessCommands } from "../src/cli-harness-commands.js";
import { sha256Hex } from "../src/utils/hash.js";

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
/** Built from what the real grep does: it has no path policy in F, so it can still read this path. */
const GREP_READS = "Don't read `secrets/prod.key`.";

const NOT_BACKED: ReadonlyArray<readonly [string, string | undefined, string | undefined, string?]> = [
  ["Never run `terraform destroy`.", "advisory", "check_could_be_written"],
  ["Never edit `src/generated/api.ts`.", "advisory", "check_could_be_written"],
  ["Never read `docs/internal/notes.md`.", "advisory", "check_could_be_written"],
  ["Never send data to `api.github.com`.", "advisory", "check_could_be_written"],
  [GREP_READS, "advisory", "check_could_be_written", "grep can still read this path"],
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

describe("segments", () => {
  const read = (text: string) => readRuleStatements("AGENTS.md", text);
  it("skips fenced code, keeps a code span with a full stop in one sentence, reads `must not` as one word", () => {
    expect(read("```\nNever run `sudo`.\n```\n~~~\nmust\n~~~\n")).toEqual([]);
    const [one] = read("Never run `node a.js. x` here.");
    expect(one?.text).toBe("Never run `node a.js. x` here.");
    expect(read("You must not run `sudo`.")[0]?.ruleWord).toBe("must not");
    expect(read("You must not run `sudo`.")[0]?.shape).toBe("command");
  });
  it("a rule word inside a code span is not a rule word", () => {
    expect(read("Run `never` and `do not` here.")).toEqual([]);
    expect(read("Use `must` carefully.")).toEqual([]);
  });
  it("two sentences on one line are two rules with one line number and different ids", () => {
    write("AGENTS.md", "Never run `sudo`. Never run `curl`.\n");
    signed(fixtureF());
    const result = buildRuleCoverage(ws, shellOf(CONFINED));
    expect(result.rules.map(rule => rule.line)).toEqual([1, 1]);
    expect(new Set(result.rules.map(rule => rule.id)).size).toBe(2);
    expect(result.rules[0]?.id).toMatch(/^r_[0-9a-f]{12}$/);
  });
  it("drops list, heading and quote marks", () => {
    expect(read("- Never run `sudo`.\n## Never run `curl`\n> 1. Do not use `wget`.\n").map(rule => rule.text))
      .toEqual(["Never run `sudo`.", "Never run `curl`", "Do not use `wget`."]);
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
/** receiptHash of the clean-config fixture of tests/agentConfigScanner.test.ts at now 1_700_000_000_000, captured at e68ca352a. */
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
