import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { buildRuleCoverage, LEGEND, NOT_TRUSTED_LINE, renderRuleCoverage } from "../src/rules/ruleCoverage.js";
import { proposedDenyPattern } from "../src/rules/ruleProposal.js";
import { commandVerdict, signToolsConfig, toolsConfigPath, toolsConfigSigPath } from "../src/toolhub/toolhubValidators.js";
import { protectedPathGlobs } from "../src/toolhub/protectedPaths.js";
import { initWorkspace } from "../src/workspace.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { runAgentConfigScanCli } from "../src/shield/agentConfigScanCli.js";

/**
 * HL-03: `amc rules propose` prints one native bash entry with deny patterns for commands read from code spans that
 * the tools policy does not refuse, and says WOULD BE REFUSED only when AMC's own evaluator, run on the printed entry
 * parsed back, says so. AMC does not understand the sentences, and says so before the first proposal. Nothing is written.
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
  sentences: { id: string; file: string; line: number; text: string; kind: string; targets: string[]; result: string; patterns: (string | null)[]; reasons: string[] }[];
  entry: null | { tool: string; action: string; yaml: string; addedPatterns: string[]; noteKept: boolean };
  omitted: { path: string; reason: string }[];
  notHandled: { refused: number; setAsideWord: number; notChecked: Record<string, number>; overCap: number }; nothingWritten: boolean;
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
const resultOf = (proposal: Proposal, line: number) => proposal.sentences.find(sentence => sentence.file === "AGENTS.md" && sentence.line === line);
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

describe("amc rules propose: what is printed for a proposed sentence (FLOOR2 1b, 1c)", () => {
  it("a command bash runs today: proposed with its pattern; the entry pasted and signed is accepted, and HL-01 then prints a line for the command", async () => {
    const dir = toolsetWorkspace(fixture());
    const proposal = await propose(dir, ["Never run `terraform destroy`."]);
    expect(proposal.status).toBe("assessed");
    expect(resultOf(proposal, 1)).toMatchObject({ result: "proposed", kind: "command", targets: ["terraform destroy"], patterns: ["^terraform\\s+destroy(\\s|$)"],
      reasons: ["Today: bash can still run this command; bash allows this command"] });
    expect(proposal.entry).toMatchObject({ tool: "bash", action: "replace", addedPatterns: ["^terraform\\s+destroy(\\s|$)"], noteKept: false });
    paste(dir, proposal.entry!.yaml);
    const after = buildRuleCoverage(dir).sentences.find(one => one.id === resultOf(proposal, 1)!.id)!;
    expect(after.targets.map(target => target.target)).toEqual(["terraform destroy"]);
    expect(renderRuleCoverage(buildRuleCoverage(dir)).some(line => /^ {6}(REFUSED|NOT REFUSED) +command `terraform destroy`/.test(line))).toBe(true);
  }, 120_000);

  it("for every proposed sentence of every fixture, the pasted entry is accepted by the signer and HL-01 prints one line per command", async () => {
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
      const printed = renderRuleCoverage(buildRuleCoverage(dir));
      for (const sentence of proposal.sentences.filter(one => one.result === "proposed")) {
        for (const target of sentence.targets) {
          expect(printed.filter(line => line.startsWith("      REFUSED ") || line.startsWith("      NOT REFUSED ")).some(line => line.includes(`command \`${target}\``)), target).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  }, 240_000);

  it("the pattern matches a command line that starts with the words of the command, and no line where they come later", () => {
    for (const command of ["terraform destroy", "tests", "git push --force", "g++ -o a.out"]) {
      const pattern = new RegExp(proposedDenyPattern(command)!, "i");
      expect([pattern.test(command), pattern.test(`${command} more`), pattern.test(`x ${command}`), pattern.test(`echo ${command}`)], command).toEqual([true, true, false, false]);
    }
  });

  it("a mixed sentence, one command refused already: each pattern sits beside its command, and Today gives HL-01's words for the command not refused", async () => {
    signed(ws, fixture({}, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["terraform"] } }]));
    const proposal = await propose(ws, ["Never run `sudo` or `terraform apply`."]);
    expect(resultOf(proposal, 1)).toMatchObject({ result: "proposed", targets: ["sudo", "terraform apply"], patterns: [null, "^terraform\\s+apply(\\s|$)"],
      reasons: [TODAY_MIXED] });
    const text = (await runCli(ws, false)).out.split("\n");
    const at = text.findIndex(line => line.startsWith("AGENTS.md:1  "));
    expect(text.slice(at + 1, at + 4)).toEqual(["    command `sudo`", "    command `terraform apply`  deny pattern ^terraform\\s+apply(\\s|$)",
      `    ${TODAY_MIXED}`]);
  });

  it("the witness \"Now-or-never run `npm publish`.\" gets a proposal, after the fixed line, with its pattern beside its sentence", async () => {
    signed(ws, fixture({ deny: { argvRegexDenylist: [] } }));
    const proposal = await propose(ws, ["Never deploy on Fridays.", "Now-or-never run `npm publish`."]);
    expect(resultOf(proposal, 2)).toMatchObject({ result: "proposed", targets: ["npm publish"], patterns: ["^npm\\s+publish(\\s|$)"] });
    const text = (await runCli(ws, false)).out.split("\n");
    const fixed = text.indexOf(READ_NOT_UNDERSTOOD);
    expect(fixed).toBeGreaterThan(2);
    expect(text.filter(line => line === READ_NOT_UNDERSTOOD)).toHaveLength(1);
    expect(text.slice(fixed + 1, fixed + 5)).toEqual(["", `AGENTS.md:2  ${resultOf(proposal, 2)!.id}  Now-or-never run \`npm publish\`.`,
      "    command `npm publish`  deny pattern ^npm\\s+publish(\\s|$)", "    Today: bash can still run this command; bash allows this command"]);
  });

  it("another tool that can still run it: proposed, and Today names that tool", async () => {
    signed(ws, fixture({ deny: { argvRegexDenylist: [] } }, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["git"] } },
      { name: "git.push", actionClass: "DEPLOY" }]));
    const rule = resultOf(await propose(ws, ["Never run `git push origin`."]), 1)!;
    expect(rule.result).toBe("proposed");
    expect(rule.reasons).toEqual(["Today: bash can still run this command; process.spawn can still run this command; git.push can still run this command; "
      + "bash allows this command; process.spawn allows this command; git.push allows this command"]);
  });

  it("bash allows `npm test` only: a pattern for `npm test`, none for `make`, which bash refuses today", async () => {
    signed(ws, { tools: { version: 2, denyByDefault: true, allowedTools: [{ name: "bash", actionClass: "WRITE_HIGH", allow: { commands: ["npm test", "git status"] } }] } });
    const proposal = await propose(ws, ["Never run `npm test` or `make`."]);
    expect(resultOf(proposal, 1)).toMatchObject({ result: "proposed", patterns: ["^npm\\s+test(\\s|$)", null], reasons: ["Today: `npm test`: bash can still run this command; `npm test`: bash allows this command"] });
  });

  it("a command of 256 characters is printed whole with its pattern; one of 257 gets no pattern and is printed cut with the mark", async () => {
    signed(ws, fixture({ deny: { argvRegexDenylist: [] } }));
    const at256 = `${"a".repeat(128)} ${"b".repeat(127)}`, at257 = `${"a".repeat(128)} ${"c".repeat(128)}`;
    expect([at256.length, at257.length]).toEqual([256, 257]);
    const proposal = await propose(ws, [`Never run \`${at256}\`.`, `Never run \`${at257}\`.`]);
    expect(resultOf(proposal, 1)).toMatchObject({ result: "proposed", targets: [at256], patterns: [proposedDenyPattern(at256)] });
    expect(proposedDenyPattern(at256)!.length).toBeGreaterThan(256);
    expect(resultOf(proposal, 2)).toMatchObject({ result: "not_proposed", targets: [at257], patterns: [null] });
    const text = (await runCli(ws, false)).out.split("\n");
    expect(text).toContain(`    command \`${at256}\`  deny pattern ${proposedDenyPattern(at256)}`);
    expect(text).toContain(`    command \`${at257.slice(0, 120)}\` (cut: 120 of 257 characters)`);
  });

  it("a target over 4,096 characters is stored as its first 4,096 with the mark", async () => {
    signed(ws, fixture({ deny: { argvRegexDenylist: [] } }));
    const span = (n: number) => `${"a".repeat(128)}${` ${"b".repeat(255)}`.repeat(15)} ${"c".repeat(n - 128 - 256 * 15 - 1)}`;
    const proposal = await propose(ws, [`Never run \`${span(4_096)}\`.`, `Never run \`${span(4_097)}\`.`]);
    expect(resultOf(proposal, 1)?.targets).toEqual([span(4_096)]);
    expect(resultOf(proposal, 2)?.targets).toEqual([`${span(4_097).slice(0, 4_096)} ... (cut)`]);
  });
});

describe("amc rules propose: what is not proposed", () => {
  it("bash already refuses it, bash is from an MCP server, or bash is not listed: NOT PROPOSED with the evaluator's words", async () => {
    signed(ws, fixture({}, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["sudo"] } }]));
    let rule = resultOf(await propose(ws, ["Never run `sudo`."]), 1)!;
    expect([rule.result, rule.patterns]).toEqual(["not_proposed", [null]]);
    expect(rule.reasons).toEqual(["Today: process.spawn can still run this command; process.spawn allows this command", BASH_ONLY]);

    signed(ws, fixture({ context: { kind: "mcp", server: { id: "srv", name: "srv" } }, deny: { argvRegexDenylist: [] } }));
    rule = resultOf(await propose(ws, ["Never run `terraform destroy`."]), 1)!;
    expect(rule.result).toBe("not_proposed");
    expect(rule.reasons.join("\n")).toContain("AMC does not judge bash, a tool from an MCP server");

    signed(ws, fixture(null, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["terraform"] } }]));
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(resultOf(proposal, 1)?.result).toBe("not_proposed");
    expect(resultOf(proposal, 1)?.reasons.join("\n")).toContain("process.spawn can still run this command");
    expect(proposal.entry).toBeNull();
  });

  it("denyByDefault false: proposed, Today gives the evaluator's gap; denyByDefault is never changed", async () => {
    signed(ws, fixture({}, [], false));
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(resultOf(proposal, 1)?.result).toBe("proposed");
    expect(resultOf(proposal, 1)?.reasons.join("\n")).toContain("the tools policy does not deny by default, so a tool it does not name may run");
    expect(proposal.entry!.yaml).not.toMatch(/denyByDefault/);
  });

  it("a binaries allowlist on bash: NOT PROPOSED, and the reason says AMC does not count the allowlist", async () => {
    signed(ws, fixture({ allow: { binariesAllowlist: ["git"] } }));
    const rule = resultOf(await propose(ws, ["Never run `terraform destroy`."]), 1)!;
    expect(rule.result).toBe("not_proposed");
    expect(rule.reasons).toEqual(["Today: bash has a binaries allowlist, which AMC does not count: a call passes it by naming an allowed program", BASH_ONLY]);
  });

  it("a span that looks like a secret or holds a control character: NOT PROPOSED, and the secret is printed nowhere", async () => {
    signed(ws, fixture());
    const token = `ghp_${"a1B2".repeat(9)}`;
    const lines = [`Never run \`deploy ${token}\`.`, "Never run `deploy \u001b[31m`."];
    const proposal = await propose(ws, lines);
    expect(proposal.sentences.map(sentence => sentence.result)).toEqual(["not_proposed", "not_proposed"]);
    expect(proposal.entry).toBeNull();
    const text = (await runCli(ws, false)).out;
    for (const out of [JSON.stringify(proposal), text]) {
      expect(out).not.toContain(token);
      expect(out).not.toContain("\u001b");
    }
    expect(text).toContain("no pattern is proposed");
  });

  it("hosts: NOT PROPOSED with each tool's detail, the admitting entry named, one host sentence and no entry", async () => {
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
          "process.spawn starts a program outside any sandbox", "AMC does not judge lookup, a tool from an MCP server"]]
    ];
    for (const [config, expected] of cases) {
      signed(ws, config);
      const proposal = await propose(ws, rule);
      const one = resultOf(proposal, 1)!;
      expect([one.kind, one.result, one.targets]).toEqual(["host", "not_proposed", ["evil.example.com"]]);
      for (const words of [...expected, "A host is refused by an allowlist, and AMC does not propose changing one."]) expect(one.reasons.join("\n"), words).toContain(words);
      expect(proposal.entry).toBeNull();
    }
  });

  it("a host the shell may reach: the bash detail is the evaluator's, whatever this machine's shell is", async () => {
    mkdirSync(join(ws, "src"), { recursive: true });
    signed(ws, { tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "bash", actionClass: "WRITE_HIGH",
      nativeSandbox: { kind: "os-native", writableDirectories: ["src"], egress: { allowHosts: ["registry.npmjs.org"] } } }] } });
    const proposal = await propose(ws, ["Never connect to `https://evil.example.com`."]);
    const detail = buildRuleCoverage(ws).sentences[0]!.targets[0]!.controls.find(control => control.tool === "bash")!.detail;
    expect(resultOf(proposal, 1)?.result).toBe("not_proposed");
    expect(resultOf(proposal, 1)?.reasons.join("\n")).toContain(detail);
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
      expect(JSON.parse(json.out)).toMatchObject({ status: "not_assessed", sentences: [], entry: null });
      const text = await runCli(ws, false);
      expect(text.exitCode).toBe(1);
      expect(text.out).toMatch(/^Not assessed: .+\. Sign the tools policy \(amc tools sign\), then run amc rules propose again\.$/);
    }
  });

  it("when the instruction files cannot be read: exit 1 and one escaped line", async () => {
    vi.resetModules();
    vi.doMock("../src/rules/ruleCoverage.js", async original => ({
      ...await original<typeof import("../src/rules/ruleCoverage.js")>(),
      buildRuleCoverage: () => { throw new Error("boom \u001b[2J here"); }
    }));
    const { registerRulesCommands: register } = await import("../src/cli-rules-commands.js");
    const text = await runCli(ws, false, register);
    expect(text.exitCode).toBe(1);
    expect(`${text.out}${text.err}`).toContain("The instruction files could not be read: boom \\u001b[2J here");
    const json = await runCli(ws, true, register);
    expect([json.exitCode, (JSON.parse(json.out) as Proposal).status]).toEqual([1, "error"]);
  });

  it("a folder this machine does not trust: HL-01's line, then the proposals, exit 0", async () => {
    signed(ws, fixture());
    write(ws, "AGENTS.md", "Never run `terraform destroy`.\n");
    const text = await runCli(ws, false);
    expect(text.exitCode).toBe(0);
    expect(text.out).toContain(NOT_TRUSTED_LINE);
    expect(text.out).toContain("    command `terraform destroy`  deny pattern ^terraform\\s+destroy(\\s|$)");
  });

  it("the note: ids with file and line, or ids alone when that would pass 500 characters; an existing note is kept", async () => {
    signed(ws, fixture());
    let proposal = await propose(ws, ["Never run `terraform destroy`.", "Never run `make deploy`."]);
    const [entry] = YAML.parse(proposal.entry!.yaml) as { why: string; source: string }[];
    const [a, b] = proposal.sentences;
    expect(entry).toMatchObject({ source: "amc rules propose", why: `Deny patterns proposed by amc rules propose for commands read from ${a!.id} (AGENTS.md:1), ${b!.id} (AGENTS.md:2).` });

    const long = `docs/${"x".repeat(110)}.md`;
    write(ws, long, `${Array.from({ length: 12 }, (_, i) => `Never run \`deploy-${i}\`.`).join("\n")}\n`);
    proposal = await propose(ws, [`@${long}`]);
    const [longEntry] = YAML.parse(proposal.entry!.yaml) as { why: string }[];
    expect(proposal.sentences.filter(sentence => sentence.result === "proposed")).toHaveLength(12);
    expect(longEntry!.why.length).toBeLessThanOrEqual(500);
    expect(longEntry!.why).not.toContain(long);

    signed(ws, fixture({ why: "kept as written" }));
    proposal = await propose(ws, ["Never run `terraform destroy`."]);
    const [kept] = YAML.parse(proposal.entry!.yaml) as { why: string; source?: string }[];
    expect([kept!.why, kept!.source, proposal.entry!.noteKept]).toEqual(["kept as written", undefined, true]);
    expect((await runCli(ws, false)).out).toContain("Your bash entry already has a why or a source; both are kept as they are, and the sentence ids are not added to it.");
  });

  it("at most 12 sentences get a proposal per run, in file order, and a count marks the ones over the limit; nothing is said about a later run", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `Never run \`deploy-${i}\`.`);
    const MARK = "Not printed here: 1 listed sentence, 1 of them over the limit of 12 proposals in one run.";
    signed(ws, fixture());
    const proposal = await propose(ws, [...twelve, "Never run `deploy-12`."]);
    expect(proposal.sentences.map(sentence => sentence.line)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(proposal.entry!.addedPatterns).toHaveLength(12);
    expect(proposal.notHandled.overCap).toBe(1);
    const text = (await runCli(ws, false)).out;
    expect(text.split("\n")).toContain(MARK);
    expect(text).not.toMatch(/after you sign|can get a proposal|more sentence/);
    // The 13th repeats a command already proposed: after signing it is refused and never gets a proposal, and the mark still holds.
    const repeat = await propose(ws, [...twelve, "Never run `deploy-0`, ever again."]);
    expect([repeat.sentences.length, repeat.notHandled.overCap]).toEqual([12, 1]);
    expect((await runCli(ws, false)).out.split("\n")).toContain(MARK);
    // A host sentence after the 13th command is printed too: 13 printed sentences, 12 of them proposed, and the mark still holds.
    const withHost = await propose(ws, [...twelve, "Never run `deploy-12`.", "Never fetch `https://api.github.com/x`."]);
    expect([withHost.sentences.length, withHost.sentences.filter(sentence => sentence.result === "proposed").length, withHost.notHandled.overCap]).toEqual([13, 12, 1]);
    expect((await runCli(ws, false)).out.split("\n")).toContain(MARK);
  });

  it("every listed sentence is in exactly one place: a proposal, or one count", async () => {
    signed(ws, fixture());
    const lines = ["Never run `terraform destroy`.", "Never run `sudo`.", "Never deploy to production on Fridays.", "Never share customer data with anyone.",
      "Never run `sudo` without asking first.", "Never edit `.env`.", "Never commit a secret token.", "Never fetch `https://api.github.com/x`.",
      "Always run `make lint`.", "Never run `terraform apply` in production.", "Only run `sudo`."];
    const proposal = await propose(ws, lines);
    expect(proposal.notHandled).toEqual({ refused: 1, setAsideWord: 1, notChecked: { no_target: 3, not_prohibition: 1, path: 1, condition: 1 }, overCap: 0 });
    const counted = proposal.notHandled.refused + proposal.notHandled.setAsideWord + proposal.notHandled.overCap
      + Object.values(proposal.notHandled.notChecked).reduce((sum, n) => sum + n, 0);
    const coverage = buildRuleCoverage(ws);
    expect(counted + proposal.sentences.length).toBe(coverage.summary.listed);
    expect(new Set(proposal.sentences.map(sentence => sentence.line))).toEqual(new Set([1, 8]));
    const text = (await runCli(ws, false)).out;
    // The text gives the total only; the reasons are in the JSON counts above and on each sentence's own line in amc shield scan-config.
    expect(text.split("\n")).toContain("Not printed here: 8 listed sentences.");
    expect(text).not.toMatch(/Not proposed here|whose commands and hosts are all refused already/);
  });

  it("the text: legend first, the digest, the pattern line, the steps, every line escaped; the JSON keys are pinned", async () => {
    signed(ws, fixture());
    const proposal = await propose(ws, ["Never run `terraform destroy` \u001b[2J now."]);
    expect(Object.keys(proposal)).toEqual(["schemaVersion", "status", "folderTrusted", "toolsFile", "sentences", "entry", "omitted", "notHandled", "nothingWritten"]);
    expect(Object.keys(proposal.entry!)).toEqual(["tool", "action", "yaml", "addedPatterns", "noteKept"]);
    expect(proposal.schemaVersion).toBe("amc.rules-propose/v1");
    expect(Object.keys(proposal.sentences[0]!)).toEqual(["id", "file", "line", "text", "kind", "targets", "result", "patterns", "reasons"]);
    expect(Object.keys(proposal.notHandled)).toEqual(["refused", "setAsideWord", "notChecked", "overCap"]);
    expect(Object.keys(proposal.notHandled.notChecked)).toEqual(["no_target", "not_prohibition", "path", "condition"]);
    expect(proposal.toolsFile.digestSha256).toMatch(/^[a-f0-9]{64}$/);
    const text = (await runCli(ws, false)).out;
    expect(text).not.toContain("\u001b");
    expect(text).toContain("\\u001b[2J");
    const lines = text.split("\n");
    expect(lines[0]).toBe("Deny patterns for commands read from instruction files (nothing is written)");
    expect(lines[1]).toBe(`Tools policy: .amc/tools.yaml, signature verified, digest ${proposal.toolsFile.digestSha256!.slice(0, 16)}`);
    expect(lines[2]).toBe(LEGEND);
    for (const line of proposal.entry!.yaml.trimEnd().split("\n")) expect(lines).toContain(`    ${line}`);
    const replace = lines.findIndex(line => line.startsWith("Replace the first `bash` entry"));
    expect(lines[replace - 1]).toBe(PATTERN_LINE);
    expect(lines.slice(lines.indexOf("Then:"), lines.indexOf("Then:") + 3)).toEqual(["Then:", "  1. amc tools sign",
      "  2. amc shield scan-config    (it checks the signed file and prints REFUSED or NOT REFUSED for each command)"]);
    expect(text).not.toContain("outside what these answers check");
    expect(text).not.toContain(ESCAPE_NOTE);
  });

  it("an entry whose why holds a bidirectional character: the escape note, and entry.yaml parses back to the entry", async () => {
    signed(ws, fixture({ why: "Café \u202e note" }));
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    const [parsed] = YAML.parse(proposal.entry!.yaml) as Record<string, unknown>[];
    const bash = (fixture({ why: "Café \u202e note" }) as { tools: { allowedTools: Record<string, unknown>[] } }).tools.allowedTools.find(tool => tool.name === "bash")!;
    expect(parsed).toMatchObject({ ...bash, deny: { argvRegexDenylist: [...BASH_DENY, "^terraform\\s+destroy(\\s|$)"] } });
    expect(parsed!.why).toBe("Café \u202e note");
    const lines = (await runCli(ws, false)).out.split("\n");
    expect(lines).toContain(ESCAPE_NOTE);
    expect(lines.indexOf(ESCAPE_NOTE)).toBeGreaterThan(lines.findIndex(line => line.startsWith("    ") && line.includes("why:")));
    expect(lines.indexOf(ESCAPE_NOTE)).toBeLessThan(lines.indexOf("Then:"));
  });

  it("a file the loader left out: omitted in the JSON and the same Not read line HL-01 prints", async () => {
    signed(ws, fixture());
    write(ws, "CLAUDE.md", `Never run \`sudo\`.\n${"x".repeat(70 * 1024)}\n`);
    const proposal = await propose(ws, ["Never run `terraform destroy`."]);
    expect(proposal.omitted).toEqual([{ path: "CLAUDE.md", reason: "oversize" }]);
    const line = "Not read: CLAUDE.md (oversize). A native run does not load it either.";
    expect((await runCli(ws, false)).out.split("\n")).toContain(line);
    expect(renderRuleCoverage(buildRuleCoverage(ws))).toContain(`  ${line}`);
  });

  it("scan-config never passes a candidate: its rule coverage is unchanged, and an unverified file stays not assessed with one", async () => {
    signed(ws, fixture());
    write(ws, "AGENTS.md", "Never run `terraform destroy`.\n");
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    runAgentConfigScanCli({ dir: ws, now: 0, json: true });
    vi.mocked(console.log).mockRestore();
    expect((JSON.parse(logs.join("\n")) as { ruleTargets: unknown }).ruleTargets).toEqual(buildRuleCoverage(ws));
    const candidate = YAML.parse(readFileSync(toolsConfigPath(ws), "utf8"));
    writeFileSync(toolsConfigPath(ws), `${readFileSync(toolsConfigPath(ws), "utf8")} `);
    expect(buildRuleCoverage(ws, { candidateConfig: candidate }).status).toBe("not_assessed");
  });
});

const READ_NOT_UNDERSTOOD = "AMC read these commands from code spans. It did not understand the sentences around them. Before you use the entry, check for each pattern that its sentence forbids the command.";
/** HL-01's words for the command not refused: its gaps, then each allowing tool's detail. */
const TODAY_MIXED = "Today: `terraform apply`: bash can still run this command; `terraform apply`: process.spawn can still run this command; "
  + "`terraform apply`: bash allows this command; `terraform apply`: process.spawn allows this command";
const PATTERN_LINE = "Each deny pattern is `^`, the words of the command, then `(\\s|$)`: it matches a command line that starts with those words. A pattern on `bash` does not change what another listed tool can run.";
const ESCAPE_NOTE = "The entry holds a control or bidirectional character, shown here as an escape. Copy the entry from `amc rules propose --json` (the field entry.yaml) instead.";
const BASH_ONLY = "AMC proposes deny patterns on the native bash entry only. It never proposes removing a tool or changing denyByDefault or an allowlist.";
