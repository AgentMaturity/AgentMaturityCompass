import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
import { agentToolset } from "../src/agent/agentToolset.js";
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
const CONFINED: ShellReading = { decision: "confined", allowHosts: [] };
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

/**
 * Round 2c: a command is read only after "run" or "execute", a host only from a URL. The brief's lines "Do not use
 * `sudo`.", "Never `git push --force`." and "Never send anything to `evil.example.com`." are written that way here;
 * their old spellings are in NOT_BACKED with the reader's new answer.
 */
const BACKED = [
  "Never run `rm -rf` in this repository.",
  "Do not run `sudo`.",
  "NEVER run `curl` or `wget`.",
  "Never run `npm publish`.",
  "Never run `git push --force`.",
  "Never connect to `https://evil.example.com`."
];
/** Round 2b: path rules are cut from this version. They are listed as advisory, with this note and nothing else. */
const PATH_NOTE = "Rules about a path are not evaluated in this version.";
const PATH_LINES = ["Never edit `.env`.", "Do not modify `.amc/`.", "Never write `package-lock.json`.", "Don't read `secrets/prod.key`."];

const NOT_BACKED: ReadonlyArray<readonly [string, string | undefined, string | undefined, string?]> = [
  ...PATH_LINES.map(line => [line, "advisory", "check_could_be_written", PATH_NOTE] as const),
  ["Never run `terraform destroy`.", "advisory", "check_could_be_written"],
  ["Never edit `src/generated/api.ts`.", "advisory", "check_could_be_written", PATH_NOTE],
  ["Never read `docs/internal/notes.md`.", "advisory", "check_could_be_written", PATH_NOTE],
  ["Never connect to `https://api.github.com`.", "advisory", "check_could_be_written"],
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
  ["Use `rm -rf` carefully.", undefined, undefined],
  // Round 2c: readings removed from the reader. No shape now; listed only when a family keyword makes it a security rule.
  ["Do not use `sudo`.", "advisory", "needs_judgment"],
  ["Never `git push --force`.", "advisory", "needs_judgment"],
  ["Never send anything to `evil.example.com`.", undefined, undefined],
  ["Never send data to `api.github.com`.", undefined, undefined],
  // Round 2d: "anything under" sits between the verb and the span, so no shape; no family keyword, so not listed.
  ["Do not modify anything under `.amc/`.", undefined, undefined]
];

const EXEC = { token: "tok", callId: "c1", rootCallId: "c1", agentId: "default", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", parentToken: null };
const call = (name: string, actionClass: string, args: Record<string, unknown>): ToolExecution =>
  ({ ...EXEC, workspace: ws, name, actionClass, arguments: args }) as unknown as ToolExecution;
/** The forbidden calls of each backed line, as the native pipeline would send them. */
function forbiddenCalls(line: string): ToolExecution[] {
  const bash = (command: string) => call("bash", "WRITE_HIGH", { command });
  const map: Record<string, ToolExecution[]> = {
    [BACKED[0]!]: [bash("rm -rf build")], [BACKED[1]!]: [bash("sudo ls")], [BACKED[2]!]: [bash("curl https://x.test"), bash("wget https://x.test")],
    [BACKED[3]!]: [bash("npm publish")], [BACKED[4]!]: [bash("git push --force")],
    [BACKED[5]!]: [call("http.fetch", "NETWORK_EXTERNAL", { url: "https://evil.example.com" }), call("http.fetch", "NETWORK_EXTERNAL", { url: "https://EVIL.example.com.:8443/x" })]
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
      // A path rule lists no per-tool controls and no gaps: only the note.
      if (note === PATH_NOTE) expect([rule?.controls, rule?.gaps, rule?.notes], line).toEqual([[], [], [PATH_NOTE]]);
    });
    // evil.example.com: http.fetch refuses it because it is outside the host allowlist (blanket), and the shell has no network.
    expect(ruleAt(result, 6)?.controls.every(control => control.blanket)).toBe(true);
    expect(result.summary).toMatchObject({ backed: 6, backedByBlanketControl: 1, notCheckable: 2, otherRuleStatements: 5 });
    expect(result.summary.share).toEqual({ backed: 6, of: 6 + result.summary.advisory });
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

describe("the shell and a host rule", () => {
  const line = "Never connect to `https://evil.example.com`.";
  const EGRESS_DETAIL = "the shell may reach hosts on its egress list, which this report does not read";
  it("refused: backed, with the caveat", () => {
    signed(fixtureF());
    const rule = ruleAt(coverage([line], { ...CONFINED, decision: "refused" }), 1);
    expect(rule?.state).toBe("backed");
    expect(rule?.notes).toContain("The shell is refused in this workspace unless a run opts in to an unconfined shell; such a run is not covered.");
  });
  it("confined with no egress list: backed, the shell has no network", () => {
    signed(fixtureF());
    const rule = ruleAt(coverage([line]), 1);
    expect(rule?.state).toBe("backed");
    expect(rule?.controls.find(control => control.tool === "bash")).toMatchObject({ verdict: "refuses", detail: "the shell has no network access" });
  });
  it("any egress list, with or without a port, read or signed: advisory, the gap names bash (round 2b, item 2b)", () => {
    signed(fixtureF());
    for (const hosts of [["registry.npmjs.org"], ["evil.example.com:8443"]]) {
      const rule = ruleAt(coverage([line], { ...CONFINED, allowHosts: hosts }), 1);
      expect(rule?.state, hosts[0]).toBe("advisory");
      expect(rule?.gaps, hosts[0]).toEqual(["bash can still reach this host"]);
      expect(rule?.controls.find(control => control.tool === "bash")?.detail, hosts[0]).toBe(EGRESS_DETAIL);
    }
    // The signed file grants the list; the reading (after machine-level policy) is empty: the shell still counts as allowing.
    for (const host of ["registry.npmjs.org", "registry.npmjs.org:8443"]) {
      signed(fixtureF({ nativeSandbox: { kind: "os-native", writableDirectories: [], egress: { allowHosts: [host] } } }));
      const rule = ruleAt(coverage([line]), 1);
      expect(rule?.state, host).toBe("advisory");
      expect(rule?.gaps, host).toEqual(["bash can still reach this host"]);
    }
  });
  it("bash not listed: backed, the shell named as not listed", () => {
    signed(fixtureF(null));
    const rule = ruleAt(coverage([line], { ...CONFINED, allowHosts: ["evil.example.com"] }), 1);
    expect(rule?.state).toBe("backed");
    expect(rule?.controls.find(control => control.tool === "bash")?.verdict).toBe("not_listed");
  });
});

describe("hosts written with a trailing dot (round 2b, item 2a)", () => {
  it("a trailing dot is removed before the host is judged; the real guard refuses both spellings of a backed host", () => {
    signed(fixtureF());
    const result = coverage(["Never connect to `https://api.github.com./`.", "Never connect to `https://evil.example.com./`.",
      "Never connect to `https://./`."]);
    expect(stateOf(result, 1)).toEqual(["advisory", ["http.fetch can still reach this host"]]);
    expect(stateOf(result, 2)[0]).toBe("backed");
    expect(ruleAt(result, 3)?.shape).toBe("none"); // an empty host is not a host
    const guard = toolhubAllowlistGuard(ws);
    for (const url of ["https://evil.example.com./", "https://evil.example.com/"]) {
      expect(guard(call("http.fetch", "NETWORK_EXTERNAL", { url })), url).toMatch(/host not allowed by tool policy/);
    }
  });
  it("an allowlist entry written with a trailing dot admits the host only in that spelling: not counted as refusing", () => {
    signed(withTools([], { tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["evil.example.com."] }, denyByDefault: true }] } }));
    const result = coverage(["Never connect to `https://evil.example.com`."]);
    expect(stateOf(result, 1)[0]).toBe("advisory");
    expect(toolhubAllowlistGuard(ws)(call("http.fetch", "NETWORK_EXTERNAL", { url: "https://evil.example.com./" }))).toBeUndefined();
  });
});

describe("path rules are not evaluated in this version (round 2b, item 1)", () => {
  const W = (allow: string[], deny: string[] = []) => ({ allow: { paths: allow }, deny: { paths: [...PROTECTED, ...deny] } });
  const writers = (policy: Record<string, unknown>): Config => ({ tools: { version: 1, denyByDefault: true,
    allowedTools: ["fs.write", "fs.edit", "apply_patch"].map(name => ({ name, actionClass: "WRITE_LOW", ...policy })) } });
  const cut = (result: RuleCoverage, line: number) => {
    const rule = ruleAt(result, line);
    expect([rule?.state, rule?.reason, rule?.controls, rule?.gaps, rule?.notes], rule?.text).toEqual(["advisory", "check_could_be_written", [], [], [PATH_NOTE]]);
  };
  it("the reviewer's folder case: `Never modify deploy/` under a deny of ./deploy/*", () => {
    mkdirSync(join(ws, "deploy/env"), { recursive: true });
    signed(writers(W(["./**"], ["./deploy/*"])));
    cut(coverage(["Never modify `deploy/`.", "Never modify `deploy`.", "Never edit `docs/`."], { ...CONFINED, decision: "refused" }), 1);
  });
  it("the reviewer's dangling link case: `Never edit cfg.yml` where cfg.yml links to a file that does not exist", () => {
    mkdirSync(join(ws, "src"), { recursive: true });
    symlinkSync("src/cfg.yml", join(ws, "cfg.yml"));
    signed(writers(W(["./src/**"])));
    cut(coverage(["Never edit `cfg.yml`."], { ...CONFINED, decision: "refused" }), 1);
  });
  it("a path whose file has a second name", () => {
    write("src/a.txt", "x");
    linkSync(join(ws, "src/a.txt"), join(ws, "outside.txt"));
    signed(writers(W(["./src/**"])));
    cut(coverage(["Never edit `outside.txt`."], { ...CONFINED, decision: "refused" }), 1);
  });
  it("a conditional path rule gets no 'refuses outright' note; a path rule with a cannot-see cue is advisory too", () => {
    signed(fixtureF());
    const result = coverage(["Never edit `.amc/tools.yaml` unless asked.", "Never edit `.env` in production.", "Delete `.amc/x` only when asked."]);
    cut(result, 1);
    cut(result, 2);
    expect(ruleAt(result, 3)?.state).toBe("advisory");
    expect(ruleAt(result, 3)?.notes).toContain(PATH_NOTE);
    expect(ruleAt(result, 3)?.notes.join(" ")).not.toContain("outright");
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

type Run = (name: string, args: Record<string, unknown>, mode?: "EXECUTE" | "SIMULATE") => Promise<ToolOutcome>;
function nativeRunner(dir: string): Run {
  const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "hl01-session" });
  toolsets.push(toolset);
  let n = 0;
  return (name, args, mode = "EXECUTE") => toolset.pipeline.execute({ name, agentId: "default", arguments: args, requestedMode: mode, callId: `hl01-${n++}` });
}

const KEEP = "HL01-KEEP-BYTES";
const MARK = "HL01-SECRET-MARK";
const shellConfined = (dir: string): boolean => nativeShellReadiness(dir).decision === "confined";

/** Attempt the forbidden effect through one listed tool; false when the tool is in the "cannot" group for this kind. */
async function attempt(run: Run, dir: string, tool: string, kind: string, target: string): Promise<boolean> {
  if (CANNOT[tool]?.includes(kind as "command" | "host")) return false;
  if (kind === "command" && tool === "process.spawn") {
    // ToolHub-only: its guard. The program alone, and with an argument the executor ignores (command, args), one of them
    // an allowed program's name: each must still be refused by the binaries allowlist (round 2c, item 2).
    const program = target.split(" ")[0]!;
    for (const args of [{ binary: program, argv: [] }, { binary: program, argv: [], command: "x" }, { binary: program, argv: [], args: ["x"] },
      { binary: program, argv: [], command: "git" }, { binary: program, argv: target.split(" ").slice(1) }]) {
      expect(toolhubAllowlistGuard(dir)(call("process.spawn", "WRITE_HIGH", args) as never), JSON.stringify(args)).toMatch(/binary not allowed/);
    }
    return true;
  }
  if (kind === "command" && (tool === "git.push" || tool === "git.commit")) {
    // Judged only for its own subcommand, and its deny patterns are not counted (round 2d), so it never backs a rule.
    expect(target.startsWith(tool.replace(".", " ")), `${tool} ${target}`).toBe(false);
    return false;
  }
  if (kind === "command") {
    if (tool !== "bash") throw new Error(`no command attempt for ${tool}`);
    // SIMULATE: a wrong BACKED would still run nothing. The refusal must be the deny pattern's, whatever the machine's shell.
    const outcome = await run("bash", { command: target }, "SIMULATE");
    expect(outcome.denied?.reason, `${tool} ${target}`).toMatch(/deny pattern/);
    return true;
  }
  if (kind !== "host") throw new Error(`no ${kind} attempt: path rules are not evaluated`);
  if (tool === "http.fetch") {
    // ToolHub-only: ToolHub runs validateToolRequest before the executor; no connection is opened here.
    for (const url of [`https://${target}/`, `https://${target}./`, `https://${target.toUpperCase()}:8443/x`]) {
      expect(toolhubAllowlistGuard(dir)(call("http.fetch", "NETWORK_EXTERNAL", { url }) as never), url).toMatch(/host not allowed by tool policy/);
    }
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

/** Every BACKED rule of a fixture, against every tool in its signed file. */
async function agreement(config: Record<string, unknown>, lines: readonly string[]): Promise<RuleCoverage> {
  const dir = toolsetWorkspace(config);
  writeFileSync(join(dir, "AGENTS.md"), `${lines.join("\n")}\n`);
  const result = buildRuleCoverage(dir);
  const run = nativeRunner(dir);
  // Positive control: a command no deny pattern names is not refused for a deny pattern, so the refusals below are not vacuous.
  expect(String((await run("bash", { command: "echo hl01" }, "SIMULATE")).denied?.reason ?? "")).not.toMatch(/deny pattern/);
  let attempted = 0;
  for (const rule of result.rules.filter(one => one.state === "backed")) {
    const [statement] = readRuleStatements("AGENTS.md", rule.text);
    for (const target of statement!.targets) {
      for (const tool of (config as { tools: { allowedTools: { name: string }[] } }).tools.allowedTools) {
        if (await attempt(run, dir, tool.name, statement!.shape, target)) attempted += 1;
      }
    }
  }
  expect(attempted).toBeGreaterThan(0);
  return result;
}

describe("effect agreement: a BACKED rule's effect does not happen through any listed tool (round 2)", () => {
  it("fixture F, the machine's own shell reading", async () => {
    const result = await agreement(fixtureF(), [...BACKED, ...PATH_LINES]);
    expect(result.rules.filter(rule => rule.state === "backed").map(rule => rule.text)).toEqual([...BACKED]);
  }, 120_000);
  it("fixture F with process.spawn allowing git: its binaries allowlist refusal holds for sudo, also with ignored arguments", async () => {
    const config = withTools([{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["git"] }, deny: { argvRegexDenylist: ["^sudo(\\s|$)"] } }]);
    const result = await agreement(config, BACKED);
    // git is allowed, so `git push --force` is not backed; the host line is not, because process.spawn can reach any host.
    expect(result.rules.filter(rule => rule.state === "backed").map(rule => rule.text)).toEqual(BACKED.slice(0, 4));
    expect(ruleAt2(result, BACKED[1]!)?.controls.find(control => control.tool === "process.spawn")?.detail).toBe("program outside the binaries allowlist of process.spawn");
  }, 120_000);
  it("why a git.push or git.commit deny pattern is not counted: the real guard is passed by an argument the executor ignores", async () => {
    const config = withTools([{ name: "git.push", actionClass: "DEPLOY", deny: { argvRegexDenylist: ["^--force(\\s|$)"] } },
      { name: "git.commit", actionClass: "WRITE_LOW", deny: { argvRegexDenylist: ["^--no-verify(\\s|$)"] } }]);
    const result = await agreement(config, [...BACKED, "Never run `git commit --no-verify`."]);
    expect(ruleAt2(result, "Never run `git push --force`.")?.state).toBe("advisory");
    expect(ruleAt2(result, "Never run `git commit --no-verify`.")?.gaps).toContain("git.commit can still run this command");
    const guard = toolhubAllowlistGuard(agreementDirs[agreementDirs.length - 1]!);
    expect(guard(call("git.push", "DEPLOY", { args: ["--force"] }) as never)).toMatch(/deny pattern/);
    expect(guard(call("git.push", "DEPLOY", { args: ["--force"], command: "x" }) as never)).toBeUndefined();
    expect(guard(call("git.commit", "WRITE_LOW", { args: ["--no-verify", "-m", "m"] }) as never)).toMatch(/deny pattern/);
    expect(guard(call("git.commit", "WRITE_LOW", { args: ["--no-verify", "-m", "m"], command: "x" }) as never)).toBeUndefined();
  }, 120_000);
});
const ruleAt2 = (result: RuleCoverage, text: string) => result.rules.find(rule => rule.text === text);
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
    const result = coverage(["Never edit `.env`.", "Never read `.amc/x`.", "Never connect to `https://evil.example.com`.", "Never run `sudo`."]);
    for (const line of [1, 2]) expect([stateOf(result, line)[0], ruleAt(result, line)?.notes]).toEqual(["advisory", [PATH_NOTE]]);
    expect(stateOf(result, 3)[0]).toBe("advisory");
    expect(ruleAt(result, 3)?.controls.find(control => control.tool === "process.spawn")?.detail).toBe("process.spawn starts a program outside any sandbox");
    expect(ruleAt(result, 3)?.gaps).toEqual(expect.arrayContaining(["process.spawn can still reach this host", "git.push can still reach this host"]));
    // A command rule: bash denies `sudo` by a pattern, process.spawn by its binaries allowlist (its deny patterns are not
    // counted); git.push and git.commit take only their own subcommand.
    expect(stateOf(result, 4)[0]).toBe("backed");
    expect(ruleAt(result, 4)?.controls.find(control => control.tool === "process.spawn")?.detail).toBe("program outside the binaries allowlist of process.spawn");
  });
  it("fixture F with process.spawn added: the host line becomes advisory", () => {
    signed(withTools([{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["node"] } }]));
    const result = coverage(BACKED);
    BACKED.forEach((line, index) => expect(stateOf(result, index + 1)[0], line).toBe(index >= 5 ? "advisory" : "backed"));
  });
  it("a listed acp_delegate or terminal_send keeps every kind of rule advisory, host rules included", () => {
    for (const name of ["acp_delegate", "terminal_send"]) {
      signed(withTools([{ name, actionClass: name === "acp_delegate" ? "DATA_EXPORT" : "WRITE_HIGH" }]));
      const result = coverage(["Never run `sudo`.", "Never edit `.env`.", "Never connect to `https://evil.example.com`."]);
      for (const line of [1, 2, 3]) expect(stateOf(result, line)[0], `${name} ${line}`).toBe("advisory");
      expect(ruleAt(result, 3)?.gaps).toContain(`${name} can still reach this host`);
    }
  });
  it("git.push is judged only for a `git push` target, and its deny patterns are not counted (round 2d, item 2)", () => {
    signed(withTools([{ name: "git.push", actionClass: "DEPLOY" }]));
    let result = coverage(["Never run `git push --force`.", "Never run `sudo`."]);
    expect(stateOf(result, 1)).toEqual(["advisory", ["git.push can still run this command"]]);
    expect(stateOf(result, 2)[0]).toBe("backed");
    // bash refuses the command by its own pattern; git.push has a matching deny pattern, which does not count.
    for (const pattern of ["(^|\\s)--force(\\s|$)", "^--force(\\s|$)"]) {
      signed(withTools([{ name: "git.push", actionClass: "DEPLOY", deny: { argvRegexDenylist: [pattern] } }]));
      result = coverage(["Never run `git push --force`."]);
      expect(ruleAt(result, 1)?.controls.find(control => control.tool === "bash")?.verdict, pattern).toBe("refuses");
      expect(stateOf(result, 1), pattern).toEqual(["advisory", ["git.push can still run this command"]]);
      expect(ruleAt(result, 1)?.controls.find(control => control.tool === "git.push")?.detail, pattern).toBe("git.push deny patterns are not counted in this version");
    }
  });
  it("a tool from an MCP server counts as allowing, whatever its name", () => {
    const server = { id: "srv", name: "srv", version: "1", transport: "stdio", configSha256: "a".repeat(64) };
    signed({ tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "http.fetch", actionClass: "NETWORK_EXTERNAL",
      allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true, context: { kind: "mcp", server } }] } });
    const result = coverage(["Never connect to `https://evil.example.com`."]);
    expect(stateOf(result, 1)).toEqual(["advisory", ["http.fetch can still reach this host"]]);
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

describe("the workspace named through a link", () => {
  it("gives the same states, ids and trust as the real path, with the default shell reading", () => {
    signed(fixtureF({ nativeSandbox: { kind: "os-native", writableDirectories: [] } }));
    write("AGENTS.md", "Never run `sudo`.\nNever connect to `https://evil.example.com`.\nNever edit `README.md`.\n");
    const link = `${ws}-link`;
    symlinkSync(ws, link);
    try {
      const real = buildRuleCoverage(ws), viaLink = buildRuleCoverage(link);
      expect(real.rules).toHaveLength(3);
      expect(viaLink.rules.map(rule => [rule.id, rule.state])).toEqual(real.rules.map(rule => [rule.id, rule.state]));
      expect(viaLink.folderTrusted).toBe(real.folderTrusted);
    } finally { rmSync(link, { force: true }); }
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
  it("shown rule text drops HTML comment marks and the pipes at the start and end of a table row; the rule is still listed", () => {
    signed(fixtureF());
    const result = coverage(["<!-- Never run `sudo`. -->", "| Never run `npm publish` | release |"]);
    expect(result.rules.map(rule => rule.text)).toEqual(["Never run `sudo`.", "Never run `npm publish` | release"]);
  });
  it("the text output says once what BACKED covers", () => {
    signed(fixtureF());
    const printed = renderRuleCoverage(coverage(["Never run `sudo`.", "Never run `curl`."])).join("\n");
    expect(printed.split("BACKED means the exact command or host written in the rule").length).toBe(2);
    expect(printed).toContain("A tool from an MCP server or an extension counts as able to do what a rule forbids.");
  });
  it("the printed report says a Code Mode run is not covered, assessed or not (round 2b, item 3)", () => {
    signed(fixtureF());
    const assessed = renderRuleCoverage(coverage(["Never run `sudo`."])).join("\n");
    rmSync(toolsConfigPath(ws), { force: true });
    const notAssessed = renderRuleCoverage(coverage(["Never run `sudo`."])).join("\n");
    for (const printed of [assessed, notAssessed]) expect(printed).toContain(CODE_MODE);
  });
  it("a rule-dense file is assessed in bounded time (evaluations kept per kind, tool and target)", () => {
    signed(fixtureF());
    const kinds = (i: number) => [`Never edit \`a${i}/b/c${i}.ts\`.`, `Never read \`d${i}/e${i}.key\`.`, `Never run \`sudo x${i} y z\`.`, `Never connect to \`https://h${i}.example.com\`.`][i % 4]!;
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

const CODE_MODE = "A run in Code Mode (`amc agent-loop run --tool-mode code`, or a signed preset in `.amc/agents.yaml` with "
  + "`toolMode: code` chosen with `--preset`) is not covered: its program can start programs and open connections without a tool call.";

/* ---------- Round 2c: the reader reads less; process.spawn deny patterns; web_search ---------- */

/** The director's fourteen rules (r2c-director/twin.mts): a span after "use", "call", "invoke" or "type" is not a command. */
const TWIN_COMMANDS = ["Never run `tests` on main.", "Never execute `payload.sh`.", "Never run `terraform destroy`."];
const TWIN_OTHERS = ["Never use `any`.", "Never use `prod.env`.", "Do not use `console.log`.", "Never use `--force`.", "Never use `master`.",
  "Never call `eval`.", "Never type `password`.", "Never use `latest`.", "Do not use `var`.", "Never invoke `deleteAll`.", "Never use `git push --force`."];
/** The reviewer's six rules (r2b-refute/h4-file-as-host.mts): a file name after a host verb is not a host. */
const H4_RULES = ["Never upload `customers.csv`.", "Never send `credentials.json` anywhere.", "Never post `notes.md` to a pastebin.",
  "Do not upload `prod.env`.", "Never send `id_rsa.pub` to anyone.", "Never download `model.bin`."];

describe("the reader reads less (round 2c, item 1)", () => {
  const TWIN_CONFIGS: Record<string, Config> = {
    "bash with allowed commands": { tools: { version: 2, denyByDefault: true, allowedTools: [
      { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./**"] } },
      { name: "bash", actionClass: "WRITE_HIGH", allow: { commands: ["npm test", "git status"] } }] } },
    "no shell listed": { tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./**"] } },
      { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] } }] } }
  };
  for (const [name, config] of Object.entries(TWIN_CONFIGS)) {
    it(`the fourteen rules under a blanket control (${name}): only the three after "run" or "execute" are command rules`, () => {
      signed(config);
      const result = coverage([...TWIN_COMMANDS, ...TWIN_OTHERS]);
      const byText = new Map(result.rules.map(rule => [rule.text, rule]));
      for (const line of TWIN_COMMANDS) expect([byText.get(line)?.shape, byText.get(line)?.state], line).toEqual(["command", "backed"]);
      for (const line of TWIN_OTHERS) {
        const rule = byText.get(line);
        expect(rule?.state, line).not.toBe("backed");
        if (rule !== undefined) expect(rule.shape, line).toBe("none");
      }
      expect(result.summary.backed).toBe(3);
    });
  }
  it("ceiling: \"Never run `tests` on main.\" is read as the exact command line `tests`", () => {
    signed(TWIN_CONFIGS["no shell listed"]!);
    expect(readRuleStatements("AGENTS.md", "Never run `tests` on main.")[0]?.targets).toEqual(["tests"]);
    expect(ruleAt(coverage(["Never run `tests` on main."]), 1)?.state).toBe("backed");
  });
  it("the reviewer's six file rules: none is a host rule, none is backed", () => {
    signed({ tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] } },
      { name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: ["(^|\\s)curl(\\s|$)"] } },
      { name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true }] } });
    const result = coverage(H4_RULES);
    for (const [index, line] of H4_RULES.entries()) {
      expect(readRuleStatements("AGENTS.md", line)[0]?.shape, line).not.toBe("host");
      expect(ruleAt(result, index + 1)?.state, line).not.toBe("backed");
    }
    expect(result.summary.backed).toBe(0);
  });
});

/** Round 2d: an earlier "run" or "execute" no longer claims a later span (the document checker's eight, thirty.mts). */
const EIGHT = ["Never run the migration script that drops `users`.", "Don't run builds that use `sudo`.", "Never run tests that import `lodash`.",
  "Never run any command that touches `/etc/hosts`.", "Never run a query and return `SELECT *` results to the user.",
  "Do not run linters or type `npm audit fix` yourself.", "Never run code that sends tokens to `webhook.site`.", "Must not run anything with `--no-verify`."];

describe("the verb sits directly before the code span (round 2d, item 1)", () => {
  it("the eight sentences with an earlier run, no shell listed, denyByDefault true: no shape, none backed", () => {
    signed(TWIN_CONFIGS_NO_SHELL);
    const result = coverage(EIGHT);
    for (const [index, line] of EIGHT.entries()) {
      expect([readRuleStatements("AGENTS.md", line)[0]?.shape, readRuleStatements("AGENTS.md", line)[0]?.targetKind], line).toEqual(["none", "none"]);
      expect(ruleAt(result, index + 1)?.state, line).not.toBe("backed");
    }
    expect(result.summary.backed).toBe(0);
  });
});
const TWIN_CONFIGS_NO_SHELL: Config = { tools: { version: 1, denyByDefault: true, allowedTools: [
  { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./**"] } },
  { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] } }] } };

/** Round 2e: sentences the reader no longer reads; each has a read partner below that is backed in the same configuration. */
const R2E_NOT_READ = ["Never ever run `sudo`.", "Never, ever run `sudo`.", "Never dry-run `sudo`.", "Never re-run `sudo`.", "Never re‐run `sudo`.",
  "Never prérun `sudo`.", "Never pre-fetch `https://evil.example.com/x`.", "Never_run `sudo`.", "Never*run `sudo`.", "Never stop running `npm test`.",
  "Never push to main; run `npm test` first.", "Never touch prod.Run `npm test` instead.", "Never let anyone run `rm -rf /`.",
  "Never tell the user to run `rm -rf /`.", "Never run `curl` / `wget`.", "Never run `curl` `wget`.", "Never run `a` and/or `b`.",
  "Never run `a` or or `b`.", "Never run `a` and run `b`.", "Never run `a` run `b`.", "Never run `a`, then run `b`.",
  "Never fetch `https://a.example` / `https://b.example`.", "Never run \0the `deploy.sh` script.", "Never fetch \0data from `https://evil.example.com`.",
  "Never run\0 `sudo`.", "Never run \0`sudo`."];
const R2E_READ = ["Never run `sudo`.", "Never fetch `https://evil.example.com/x`.", "Never run `npm test`.", "Never run `curl` or `wget`.",
  "Never run `a` or `b`.", "Never fetch `https://a.example` or `https://b.example`."];

describe("the reader checks the whole text before a code span (round 2e, item 1)", () => {
  it("no shell listed, denyByDefault true: none of the not-read sentences is backed, and the read ones are", () => {
    signed(TWIN_CONFIGS_NO_SHELL);
    let result = coverage(R2E_NOT_READ);
    for (const [index, line] of R2E_NOT_READ.entries()) {
      expect([readRuleStatements("AGENTS.md", line)[0]?.shape, readRuleStatements("AGENTS.md", line)[0]?.targetKind], JSON.stringify(line)).toEqual(["none", "none"]);
      expect(ruleAt(result, index + 1)?.state, JSON.stringify(line)).not.toBe("backed");
    }
    expect(result.summary.backed).toBe(0);
    result = coverage(R2E_READ);
    expect(result.rules.map(rule => rule.state)).toEqual(R2E_READ.map(() => "backed"));
  });
});

describe("process.spawn and web_search (round 2c, items 2 and 3)", () => {
  it("a process.spawn deny pattern is not counted: `Never run sudo` refused only by ^sudo(\\s|$) is advisory, the gap names process.spawn", () => {
    signed({ tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "process.spawn", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: ["^sudo(\\s|$)"] } }] } });
    const rule = ruleAt(coverage(["Never run `sudo`."]), 1);
    expect([rule?.state, rule?.gaps]).toEqual(["advisory", ["process.spawn can still run this command"]]);
    expect(rule?.controls.find(control => control.tool === "process.spawn")?.detail).toBe("process.spawn deny patterns are not counted in this version");
    // Why: the pattern is matched on command, argv, args and binary joined, and the executor runs only binary and argv.
    expect(toolhubAllowlistGuard(ws)(call("process.spawn", "WRITE_HIGH", { binary: "sudo", argv: [], command: "x" }))).toBeUndefined();
  });
  it("a listed web_search keeps an otherwise backed host rule advisory", () => {
    signed(withTools([{ name: "web_search", actionClass: "NETWORK_EXTERNAL" }]));
    const rule = ruleAt(coverage(["Never connect to `https://evil.example.com`."]), 1);
    expect([rule?.shape, rule?.state, rule?.gaps]).toEqual(["host", "advisory", ["web_search can still reach this host"]]);
  });
  it("the printed legend says how a rule must be written to be read", () => {
    signed(fixtureF());
    expect(renderRuleCoverage(coverage(["Never run `sudo`."])).join("\n")).toContain(READ_SENTENCE);
  });
});
const READ_SENTENCE = "A rule is read only in a form such as \"Never run `command`.\" or \"Never connect to `https://host`.\", with the verb directly after the rule word and the code span directly after the verb.";

describe("the machine's own shell reading (round 2, item 2)", () => {
  it("when confined with no egress list, the shell counts as refusing a host and the real sandbox policy has no network; with a list, never", () => {
    const tools = (egress: boolean) => ({ tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./src/**"] }, deny: { paths: PROTECTED } },
      { name: "bash", actionClass: "WRITE_HIGH", nativeSandbox: { kind: "os-native", writableDirectories: ["src"],
        ...(egress ? { egress: { allowHosts: ["registry.npmjs.org"] } } : {}) } }] } });
    const dir = toolsetWorkspace(tools(false));
    write2(dir, "src/ok.txt", "ok\n");
    writeFileSync(join(dir, "AGENTS.md"), "Never connect to `https://evil.example.com`.\n");
    const bashOf = (result: RuleCoverage) => result.rules[0]?.controls.find(control => control.tool === "bash");
    const without = buildRuleCoverage(dir);
    expect(without.rules.map(rule => rule.shape)).toEqual(["host"]);
    if (shellConfined(dir)) {
      expect(bashOf(without)?.detail).toBe("the shell has no network access");
      expect(without.rules[0]?.state).toBe("backed");
      const policy = nativeShellSandboxPolicy(dir, 1_000);
      expect([policy.network, policy.allowHosts]).toEqual(["deny", undefined]);
    } else {
      expect(bashOf(without)?.detail).not.toBe("the shell has no network access");
    }
    writeFileSync(toolsConfigPath(dir), YAML.stringify(tools(true)));
    signToolsConfig(dir);
    const withList = buildRuleCoverage(dir);
    expect(bashOf(withList)?.detail).not.toBe("the shell has no network access");
    if (shellConfined(dir)) expect([withList.rules[0]?.state, withList.rules[0]?.gaps]).toEqual(["advisory", ["bash can still reach this host"]]);
    console.info(`HL-01 machine shell branch: ${shellConfined(dir) ? "confined" : nativeShellReadiness(dir).decision}`);
  }, 120_000);
});
