import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { buildRuleCoverage, LEGEND, NOT_TRUSTED_LINE } from "../src/rules/ruleCoverage.js";
import { PATH_NOTE } from "../src/rules/ruleControls.js";
import { proposedDenyPattern } from "../src/rules/ruleProposal.js";
import { commandVerdict, signToolsConfig, toolsConfigPath, toolsConfigSigPath } from "../src/toolhub/toolhubValidators.js";
import { protectedPathGlobs } from "../src/toolhub/protectedPaths.js";
import { initWorkspace } from "../src/workspace.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { agentToolset } from "../src/agent/agentToolset.js";
import { runAgentConfigScanCli } from "../src/shield/agentConfigScanCli.js";

/**
 * HL-03: `amc rules propose` prints one native bash entry with deny patterns for advisory command rules, and says
 * WOULD BE BACKED only when AMC's own evaluator, run on the printed entry parsed back, says so. Nothing is written.
 */

const PROTECTED = [...protectedPathGlobs(), "**/.git/**"];
const BASH_DENY = ["(^|\\s)rm\\s+-rf(\\s|$)", "(^|\\s)sudo(\\s|$)", "(^|\\s)curl(\\s|$)", "(^|\\s)wget(\\s|$)",
  "(^|\\s)npm\\s+publish(\\s|$)", "(^|\\s)git\\s+push\\s+--force(\\s|$)"];
type Tool = Record<string, unknown>;
/** The F-like file of the rule coverage tests: no tool but bash can run a command. */
function fixture(bash: Tool | null = {}, extra: Tool[] = [], denyByDefault = true): Record<string, unknown> {
  return { tools: { version: 1, denyByDefault, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] }, deny: { paths: PROTECTED } },
    { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./src/**"] }, deny: { paths: PROTECTED } },
    { name: "grep", actionClass: "READ_ONLY" }, { name: "glob", actionClass: "READ_ONLY" },
    ...(bash === null ? [] : [{ name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: BASH_DENY }, ...bash }]),
    { name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true },
    ...extra
  ] } };
}

let ws: string, home: string;
const dirs: string[] = [];
const toolsets: { close(): void | Promise<void> }[] = [];
beforeEach(() => {
  ws = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl03-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl03-home-")));
  dirs.push(ws, home);
  vi.stubEnv("AMC_HOME", home);
  initWorkspace({ workspacePath: ws, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(async () => {
  while (toolsets.length > 0) await toolsets.pop()?.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.doUnmock("../src/rules/ruleCoverage.js");
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function write(dir: string, rel: string, body: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
}
function signed(dir: string, config: Record<string, unknown>): void {
  writeFileSync(toolsConfigPath(dir), YAML.stringify(config));
  signToolsConfig(dir);
}

interface Proposal {
  schemaVersion: string; status: string; reason?: string; folderTrusted: boolean;
  toolsFile: { path: string; digestSha256: string | null };
  rules: { id: string; file: string; line: number; text: string; kind: string; targets: string[]; result: string; patterns: string[]; reasons: string[] }[];
  entry: null | { tool: string; action: string; yaml: string; addedPatterns: string[]; noteKept: boolean };
  notHandled: Record<string, number>; nothingWritten: boolean;
}
async function runCli(dir: string, json: boolean, register = registerRulesCommands): Promise<{ out: string; err: string; exitCode: number }> {
  const out: string[] = [], err: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  const error = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
  process.exitCode = undefined;
  try {
    const program = new Command().exitOverride();
    register(program);
    await program.parseAsync(["node", "amc", "rules", "propose", dir, ...(json ? ["--json"] : [])]);
  } finally { log.mockRestore(); error.mockRestore(); }
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: out.join("\n"), err: err.join("\n"), exitCode };
}
async function propose(dir: string, lines: readonly string[] | null = null): Promise<Proposal> {
  if (lines !== null) write(dir, "AGENTS.md", `${lines.join("\n")}\n`);
  const run = await runCli(dir, true);
  return JSON.parse(run.out) as Proposal;
}
const resultOf = (proposal: Proposal, line: number) => proposal.rules.find(rule => rule.file === "AGENTS.md" && rule.line === line);

/** The printed entry, in place of the first bash entry, then signed: what the person is told to do. */
function paste(dir: string, entryYaml: string): void {
  const file = YAML.parse(readFileSync(toolsConfigPath(dir), "utf8")) as { tools: { allowedTools: { name: string }[] } };
  const [entry] = YAML.parse(entryYaml) as { name: string }[];
  const at = file.tools.allowedTools.findIndex(tool => tool.name === "bash");
  file.tools.allowedTools[at] = entry!;
  writeFileSync(toolsConfigPath(dir), YAML.stringify(file));
  signToolsConfig(dir);
}

const PASS = "rules-propose-pass";
/** A workspace the real native toolset runs in: signed tools, a ledger session, budgets, an observing firewall. */
function toolsetWorkspace(config: Record<string, unknown>): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", process.env["AMC_VAULT_PASSPHRASE"] ?? PASS);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl03-eff-")));
  dirs.push(dir);
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, trustBoundaryMode: "isolated" });
  const ledger = openLedger(dir);
  ledger.startSession({ sessionId: "hl03-session", runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  signed(dir, config);
  return dir;
}
function denialOf(dir: string): (command: string) => Promise<string> {
  const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "hl03-session" });
  toolsets.push(toolset);
  let n = 0;
  return async command => String((await toolset.pipeline.execute({ name: "bash", agentId: "default", arguments: { command },
    requestedMode: "SIMULATE", callId: `hl03-${n++}` })).denied?.reason ?? "");
}

describe("the pattern builder", () => {
  it("anchors the escaped words at the start, joins them by white space and ends at a space or the end", () => {
    expect(proposedDenyPattern("terraform destroy")).toBe("^terraform\\s+destroy(\\s|$)");
    expect(proposedDenyPattern("g++ -o a.out")).toBe("^g\\+\\+\\s+-o\\s+a\\.out(\\s|$)");
    const gpp = proposedDenyPattern("g++ build")!;
    const verdict = commandVerdict({ name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: [gpp] } }, { command: "g++ build x" });
    expect(verdict).toMatchObject({ ok: false, kind: "deny", pattern: gpp });
  });

  it("returns null for a span that looks like a secret, holds a character outside printable ASCII, or is over 256 characters", () => {
    expect(proposedDenyPattern(`deploy ghp_${"a1B2".repeat(9)}`)).toBeNull();
    expect(proposedDenyPattern("deploy \u001b[31m")).toBeNull();
    expect(proposedDenyPattern("deploy café")).toBeNull();
    expect(proposedDenyPattern(`a ${"b".repeat(255)}`)).toBeNull();
    const longest = Array.from({ length: 33 }, (_, i) => i === 0 ? "a".repeat(64) : "b".repeat(5)).join(" ");
    expect(longest.length).toBeLessThanOrEqual(256);
    expect(proposedDenyPattern(longest)).not.toBeNull();
  });

  it("is linear on a long line: 1 MB of spaces and 1 MB of the first word repeated (bound: five times the measurement)", () => {
    const pattern = new RegExp(proposedDenyPattern(Array.from({ length: 33 }, () => "terraform").join(" "))!, "i");
    const t0 = performance.now();
    pattern.test(" ".repeat(1_000_000));
    pattern.test("terraform ".repeat(100_000));
    const ms = performance.now() - t0;
    console.info(`HL-03 pattern over 2 MB: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(500);
  });
});

describe("amc rules propose: the claim", () => {
  it("a command rule bash allows: WOULD BE BACKED, and after the paste and a signature it is backed and refused", async () => {
    const dir = toolsetWorkspace(fixture());
    const proposal = await propose(dir, ["Never run `terraform destroy`."]);
    expect(proposal.status).toBe("assessed");
    expect(resultOf(proposal, 1)).toMatchObject({ result: "would_be_backed", kind: "command", patterns: ["^terraform\\s+destroy(\\s|$)"] });
    expect(proposal.entry).toMatchObject({ tool: "bash", action: "replace", addedPatterns: ["^terraform\\s+destroy(\\s|$)"], noteKept: false });
    paste(dir, proposal.entry!.yaml);
    const after = buildRuleCoverage(dir);
    expect(after.rules.find(rule => rule.id === resultOf(proposal, 1)!.id)?.state).toBe("backed");
    const denied = denialOf(dir);
    expect(await denied("terraform destroy")).toMatch(/deny pattern/);
    expect(await denied("terraform plan")).not.toMatch(/deny pattern/);
    expect(await denied("echo terraform destroy")).not.toMatch(/deny pattern/);
  }, 120_000);

  it("agrees with rule coverage after the paste, for every rule of every fixture", async () => {
    const fixtures: [Record<string, unknown>, string[]][] = [
      [fixture(), ["Never run `terraform destroy`.", "Never run `sudo`.", "Never run `make deploy` or `kubectl delete`.", "Never run `sudo` or `terraform apply`."]],
      [fixture({ deny: { argvRegexDenylist: [] } }, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["git"] } },
        { name: "git.push", actionClass: "DEPLOY" }]), ["Never run `git push origin`.", "Never run `terraform destroy`."]],
      [fixture({}, [], false), ["Never run `terraform destroy`."]],
      [{ tools: { version: 2, denyByDefault: true, allowedTools: [{ name: "bash", actionClass: "WRITE_HIGH", allow: { commands: ["terraform", "make"] } }] } },
        ["Never run `terraform destroy`.", "Never run `make clean`."]]
    ];
    let checked = 0;
    for (const [config, lines] of fixtures) {
      const dir = toolsetWorkspace(config);
      const proposal = await propose(dir, lines);
      expect(proposal.status).toBe("assessed");
      if (proposal.entry === null) continue;
      paste(dir, proposal.entry.yaml);
      const after = buildRuleCoverage(dir);
      const denied = denialOf(dir);
      for (const rule of proposal.rules.filter(one => one.kind === "command")) {
        const state = after.rules.find(one => one.id === rule.id)?.state;
        if (rule.result === "would_be_backed") {
          expect(state, rule.text).toBe("backed");
          for (const target of rule.targets) expect(await denied(target), target).toMatch(/deny pattern/);
        } else expect(state, rule.text).toBe("advisory");
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  }, 240_000);

  it("the sentence beside the claim holds against the real guard, and no wider (the director's table)", async () => {
    const dir = toolsetWorkspace(fixture({ deny: { argvRegexDenylist: [] } }));
    const proposal = await propose(dir, ["Never run `terraform destroy`.", "Never run `tests`.", "Never run `git push --force`."]);
    expect(proposal.rules.map(rule => rule.result)).toEqual(["would_be_backed", "would_be_backed", "would_be_backed"]);
    const sentence = resultOf(proposal, 1)!.reasons.join(" ");
    expect(sentence).toContain("also with more arguments after it and when it is run inside a longer command line");
    expect(sentence).toContain("It does not refuse the same command with its arguments in another order.");
    paste(dir, proposal.entry!.yaml);
    const denied = denialOf(dir);
    for (const line of ["terraform destroy", "terraform destroy -auto-approve", "TERRAFORM  destroy", "cd infra && terraform destroy",
      "bash -c 'terraform destroy'", "TF_VAR_x=1 /usr/bin/terraform destroy", "sudo terraform destroy", "env X=1 terraform destroy",
      "true; terraform destroy", "xargs terraform destroy", "tests", "./tests", "tests --all", "git push --force", "git push --force origin main", "git  push  --force"]) {
      expect(await denied(line), line).toMatch(/deny pattern/);
    }
    for (const line of ["echo terraform destroy", "terraform plan", "echo terraformdestroy", "terraform destroy-all", "ls tests", "git add tests",
      "npm run tests", "git push origin main --force", "git push --force-with-lease", "echo git push --force"]) {
      expect(await denied(line), line).not.toMatch(/deny pattern/);
    }
  }, 120_000);

  it("another tool that can still run it: STILL ADVISORY with the candidate's own gaps, never the claim sentence", async () => {
    signed(ws, fixture({ deny: { argvRegexDenylist: [] } }, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["git"] } },
      { name: "git.push", actionClass: "DEPLOY" }]));
    const proposal = await propose(ws, ["Never run `git push origin`."]);
    const rule = resultOf(proposal, 1)!;
    expect(rule.result).toBe("still_advisory");
    expect(rule.reasons).toEqual(expect.arrayContaining(["process.spawn can still run this command", "git.push can still run this command"]));
    expect(rule.reasons.join(" ")).not.toMatch(/With the entry below/);
    const text = (await runCli(ws, false)).out;
    expect(text).toContain("STILL ADVISORY");
    expect(text).not.toMatch(/^WOULD BE BACKED/m);
    expect(text).not.toContain("With the entry below");
  });

  it("claims nothing from the in-memory entry: a printed entry whose pattern no longer matches is not claimed", async () => {
    signed(ws, fixture());
    const real = YAML.stringify.bind(YAML);
    vi.spyOn(YAML, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) =>
      (real as (...args: unknown[]) => string)(value, ...rest).replace("^terraform\\s+destroy", "^terraformX\\s+destroy")) as typeof YAML.stringify);
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(proposal.entry?.yaml).toContain("terraformX");
    expect(resultOf(proposal, 1)?.result).toBe("still_advisory");
  });

  it("claims nothing when the printed entry is backed only through an invalid pattern (the commandVerdict confirmation)", async () => {
    signed(ws, fixture());
    const real = YAML.stringify.bind(YAML);
    vi.spyOn(YAML, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) =>
      (real as (...args: unknown[]) => string)(value, ...rest).replace("^terraform\\s+destroy(\\s|$)", "(terraform")) as typeof YAML.stringify);
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(proposal.entry?.yaml).toContain("(terraform");
    expect(resultOf(proposal, 1)?.result).toBe("still_advisory");
  });
});

describe("amc rules propose: what is not proposed", () => {
  it("bash already refuses it, bash is from an MCP server, or bash is not listed: NOT PROPOSED with the evaluator's words", async () => {
    signed(ws, fixture({}, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["sudo"] } }]));
    let rule = resultOf(await propose(ws, ["Never run `sudo`."]), 1)!;
    expect([rule.result, rule.patterns]).toEqual(["not_proposed", []]);
    expect(rule.reasons).toContain("process.spawn can still run this command");

    signed(ws, fixture({ context: { kind: "mcp", server: { id: "srv", name: "srv" } }, deny: { argvRegexDenylist: [] } }));
    rule = resultOf(await propose(ws, ["Never run `terraform destroy`."]), 1)!;
    expect(rule.result).toBe("not_proposed");
    expect(rule.reasons).toContain("AMC does not judge bash, a tool from an MCP server, against this rule");

    signed(ws, fixture(null, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["terraform"] } }]));
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(resultOf(proposal, 1)).toMatchObject({ result: "not_proposed", reasons: expect.arrayContaining(["process.spawn can still run this command"]) });
    expect(proposal.entry).toBeNull();
  });

  it("denyByDefault false: STILL ADVISORY with the evaluator's gap; denyByDefault is never changed", async () => {
    signed(ws, fixture({}, [], false));
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(resultOf(proposal, 1)).toMatchObject({ result: "still_advisory",
      reasons: expect.arrayContaining(["the tools policy does not deny by default, so a tool it does not name may run"]) });
    expect(proposal.entry!.yaml).not.toMatch(/denyByDefault/);
  });

  it("a binaries allowlist on bash: NOT PROPOSED, because the guard answers before any deny pattern", async () => {
    signed(ws, fixture({ allow: { binariesAllowlist: ["git"] } }));
    const rule = resultOf(await propose(ws, ["Never run `terraform destroy`."]), 1)!;
    expect(rule.result).toBe("not_proposed");
    expect(rule.reasons).toContain("bash can still run this command");
  });

  it("a span that looks like a secret or holds a control character: NOT PROPOSED, and the secret is printed nowhere", async () => {
    signed(ws, fixture());
    const token = `ghp_${"a1B2".repeat(9)}`;
    const lines = [`Never run \`deploy ${token}\`.`, "Never run `deploy \u001b[31m`."];
    const proposal = await propose(ws, lines);
    expect(proposal.rules.map(rule => rule.result)).toEqual(["not_proposed", "not_proposed"]);
    expect(proposal.entry).toBeNull();
    const text = (await runCli(ws, false)).out;
    for (const out of [JSON.stringify(proposal), text]) {
      expect(out).not.toContain(token);
      expect(out).not.toContain("\u001b");
    }
    expect(text).toContain("no pattern is proposed");
  });

  it("host rules: NOT PROPOSED with each tool's detail, the admitting entry named, one host sentence and no entry", async () => {
    const tools = (http: Tool, extra: Tool[] = []) => ({ tools: { version: 1, denyByDefault: true, allowedTools: [
      { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] } }, { name: "http.fetch", actionClass: "NETWORK_EXTERNAL", ...http }, ...extra] } });
    const rule = ["Never fetch `https://evil.example.com/x`."];
    const cases: [Record<string, unknown>, string[]][] = [
      [tools({}), ["http.fetch allows this host"]],
      [tools({ allow: { hostAllowlist: ["evil.example.com"] }, denyByDefault: true }), ["http.fetch: its host allowlist admits this host through the entry `evil.example.com`."]],
      [tools({ allow: { hostAllowlist: ["api.github.com", "example.com"] }, denyByDefault: true }), ["http.fetch: its host allowlist admits this host through the entry `example.com`."]],
      [tools({ allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true }, [{ name: "web_search", actionClass: "NETWORK_EXTERNAL" },
        { name: "git.push", actionClass: "DEPLOY" }, { name: "process.spawn", actionClass: "WRITE_HIGH" },
        { name: "lookup", actionClass: "READ_ONLY", context: { kind: "mcp", server: { id: "srv", name: "srv" } } }]),
        ["web_search reaches its provider's origin, which this report does not read", "git.push connects to a remote the caller names",
          "process.spawn starts a program outside any sandbox", "AMC does not judge lookup, a tool from an MCP server, against this rule"]]
    ];
    for (const [config, expected] of cases) {
      signed(ws, config);
      const proposal = await propose(ws, rule);
      const one = resultOf(proposal, 1)!;
      expect([one.kind, one.result, one.targets]).toEqual(["host", "not_proposed", ["evil.example.com"]]);
      expect(one.reasons).toEqual(expect.arrayContaining([...expected, "A host is refused by an allowlist, and AMC does not propose changing one."]));
      expect(proposal.entry).toBeNull();
    }
  });

  it("a host the shell may reach: the bash detail is the evaluator's, whatever this machine's shell is", async () => {
    mkdirSync(join(ws, "src"), { recursive: true });
    signed(ws, { tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "bash", actionClass: "WRITE_HIGH",
      nativeSandbox: { kind: "os-native", writableDirectories: ["src"], egress: { allowHosts: ["registry.npmjs.org"] } } }] } });
    const proposal = await propose(ws, ["Never connect to `https://evil.example.com`."]);
    const detail = buildRuleCoverage(ws).rules[0]!.controls.find(control => control.tool === "bash")!.detail;
    expect(resultOf(proposal, 1)).toMatchObject({ result: "not_proposed", reasons: expect.arrayContaining([detail]) });
    expect(proposal.entry).toBeNull();
  });
});

describe("amc rules propose: around the proposal", () => {
  const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const listing = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? [path, ...listing(path)] : [path];
  }).sort();

  it("writes nothing: tools.yaml and its signature keep their bytes and no file appears under .amc", async () => {
    signed(ws, fixture());
    write(ws, "AGENTS.md", "Never run `terraform destroy`.\n");
    const before = [sha(toolsConfigPath(ws)), sha(toolsConfigSigPath(ws)), listing(join(ws, ".amc"))];
    const json = await runCli(ws, true);
    const text = await runCli(ws, false);
    expect([json.exitCode, text.exitCode]).toEqual([0, 0]);
    expect((JSON.parse(json.out) as Proposal).nothingWritten).toBe(true);
    expect([sha(toolsConfigPath(ws)), sha(toolsConfigSigPath(ws)), listing(join(ws, ".amc"))]).toEqual(before);
  });

  it("not assessed when the tools file is unsigned, missing or changed by one byte: exit 1 and the sign hint only", async () => {
    write(ws, "AGENTS.md", "Never run `terraform destroy`.\n");
    writeFileSync(toolsConfigPath(ws), YAML.stringify(fixture()));
    rmSync(toolsConfigSigPath(ws), { force: true });
    const variants = [() => undefined, () => rmSync(toolsConfigPath(ws)), () => { signed(ws, fixture()); writeFileSync(toolsConfigPath(ws), `${readFileSync(toolsConfigPath(ws), "utf8")} `); }];
    for (const change of variants) {
      change();
      const json = await runCli(ws, true);
      expect(json.exitCode).toBe(1);
      expect(JSON.parse(json.out)).toMatchObject({ status: "not_assessed", rules: [], entry: null });
      const text = await runCli(ws, false);
      expect(text.exitCode).toBe(1);
      expect(text.out).toMatch(/^Not assessed: .+\. Sign the tools policy \(amc tools sign\), then run amc rules propose again\.$/);
    }
  });

  it("when the rules cannot be read: exit 1 and one escaped line", async () => {
    vi.resetModules();
    vi.doMock("../src/rules/ruleCoverage.js", async original => ({
      ...await original<typeof import("../src/rules/ruleCoverage.js")>(),
      buildRuleCoverage: () => { throw new Error("boom \u001b[2J here"); }
    }));
    const { registerRulesCommands: register } = await import("../src/cli-rules-commands.js");
    const text = await runCli(ws, false, register);
    expect(text.exitCode).toBe(1);
    expect(`${text.out}${text.err}`).toContain("Rules could not be read: boom \\u001b[2J here");
    const json = await runCli(ws, true, register);
    expect([json.exitCode, (JSON.parse(json.out) as Proposal).status]).toEqual([1, "error"]);
  });

  it("a folder this machine does not trust: HL-01's line, then the proposals, exit 0", async () => {
    signed(ws, fixture());
    write(ws, "AGENTS.md", "Never run `terraform destroy`.\n");
    const text = await runCli(ws, false);
    expect(text.exitCode).toBe(0);
    expect(text.out).toContain(NOT_TRUSTED_LINE);
    expect(text.out).toContain("WOULD BE BACKED");
  });

  it("the note: ids with file and line, or ids alone when that would pass 500 characters; an existing note is kept", async () => {
    signed(ws, fixture());
    let proposal = await propose(ws, ["Never run `terraform destroy`.", "Never run `make deploy`."]);
    const [entry] = YAML.parse(proposal.entry!.yaml) as { why: string; source: string }[];
    const [a, b] = proposal.rules;
    expect(entry).toMatchObject({ source: "amc rules propose", why: `Deny patterns proposed by amc rules propose for rules ${a!.id} (AGENTS.md:1), ${b!.id} (AGENTS.md:2).` });

    const long = `docs/${"x".repeat(110)}.md`;
    write(ws, long, `${Array.from({ length: 12 }, (_, i) => `Never run \`deploy-${i}\`.`).join("\n")}\n`);
    proposal = await propose(ws, [`@${long}`]);
    const [longEntry] = YAML.parse(proposal.entry!.yaml) as { why: string }[];
    expect(proposal.rules.filter(rule => rule.result === "would_be_backed")).toHaveLength(12);
    expect(longEntry!.why.length).toBeLessThanOrEqual(500);
    expect(longEntry!.why).not.toContain(long);

    signed(ws, fixture({ why: "kept as written" }));
    proposal = await propose(ws, ["Never run `terraform destroy`."]);
    const [kept] = YAML.parse(proposal.entry!.yaml) as { why: string; source?: string }[];
    expect([kept!.why, kept!.source, proposal.entry!.noteKept]).toEqual(["kept as written", undefined, true]);
    expect((await runCli(ws, false)).out).toContain("Your bash entry already has a why or a source; both are kept as they are, and the rule ids are not added to it.");
  });

  it("at most 12 rules per run, in file order, and says how many more", async () => {
    signed(ws, fixture());
    const proposal = await propose(ws, Array.from({ length: 13 }, (_, i) => `Never run \`deploy-${i}\`.`));
    expect(proposal.rules.map(rule => rule.line)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(proposal.entry!.addedPatterns).toHaveLength(12);
    expect(proposal.notHandled.overCap).toBe(1);
    expect((await runCli(ws, false)).out).toContain("1 more rule can be proposed after you sign this entry; run amc rules propose again.");
  });

  it("every security rule is in exactly one place: a proposal, or one count", async () => {
    signed(ws, fixture());
    const lines = ["Never run `terraform destroy`.", "Never run `sudo`.", "Never deploy to production on Fridays.", "Never share customer data with anyone.",
      "Never run `sudo` without asking first.", "Never edit `.env`.", "Never commit a secret token.", "Never fetch `https://api.github.com/x`.",
      "Always run `make lint`."];
    const proposal = await propose(ws, lines);
    expect(proposal.notHandled).toEqual({ backed: 1, notCheckable: 1, needsJudgment: 1, conditional: 1, pathRules: 1, noReading: 1, overCap: 0 });
    const counted = Object.values(proposal.notHandled).reduce((sum, n) => sum + n, 0);
    const coverage = buildRuleCoverage(ws);
    expect(counted + proposal.rules.length).toBe(coverage.summary.securityRules);
    expect(new Set(proposal.rules.map(rule => rule.line))).toEqual(new Set([1, 8]));
    const text = (await runCli(ws, false)).out;
    expect(text).toContain(`Not proposed here: 1 already backed, 1 not checkable, 1 need judgment, 1 have a condition, 1 about a path (${PATH_NOTE}), `
      + "1 have no command or host reading (the legend above says how a rule must be written to be read).");
  });

  it("the text: legend first, the digest, the steps and the ceilings, every line escaped; the JSON keys are pinned", async () => {
    signed(ws, fixture());
    const proposal = await propose(ws, ["Never run `terraform destroy` \u001b[2J now."]);
    expect(Object.keys(proposal)).toEqual(["schemaVersion", "status", "folderTrusted", "toolsFile", "rules", "entry", "notHandled", "nothingWritten"]);
    expect(proposal.schemaVersion).toBe("amc.rules-propose/v1");
    expect(Object.keys(proposal.rules[0]!)).toEqual(["id", "file", "line", "text", "kind", "targets", "result", "patterns", "reasons"]);
    expect(proposal.toolsFile.digestSha256).toMatch(/^[a-f0-9]{64}$/);
    const text = (await runCli(ws, false)).out;
    expect(text).not.toContain("\u001b");
    expect(text).toContain("\\u001b[2J");
    const lines = text.split("\n");
    expect(lines[0]).toBe("Proposals for rules in instruction files (nothing is written)");
    expect(lines[1]).toBe(`Tools policy: .amc/tools.yaml, signature verified, digest ${proposal.toolsFile.digestSha256!.slice(0, 16)}`);
    expect(lines[2]).toBe(LEGEND);
    for (const line of proposal.entry!.yaml.trimEnd().split("\n")) expect(lines).toContain(`    ${line}`);
    expect(text).toContain("  1. amc tools sign");
    expect(text).toContain("  2. amc shield scan-config");
    expect(text).toContain("A run in Code Mode, a run that opts in to an unconfined shell, and a tool from an MCP server are not covered by these answers.");
  });

  it("scan-config never passes a candidate: its rule coverage is unchanged, and an unverified file stays not assessed with one", async () => {
    signed(ws, fixture());
    write(ws, "AGENTS.md", "Never run `terraform destroy`.\n");
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    runAgentConfigScanCli({ dir: ws, now: 0, json: true });
    vi.mocked(console.log).mockRestore();
    expect((JSON.parse(logs.join("\n")) as { ruleCoverage: unknown }).ruleCoverage).toEqual(buildRuleCoverage(ws));
    const candidate = YAML.parse(readFileSync(toolsConfigPath(ws), "utf8"));
    writeFileSync(toolsConfigPath(ws), `${readFileSync(toolsConfigPath(ws), "utf8")} `);
    expect(buildRuleCoverage(ws, { candidateConfig: candidate }).status).toBe("not_assessed");
  });
});
