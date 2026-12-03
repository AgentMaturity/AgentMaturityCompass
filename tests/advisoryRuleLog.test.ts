import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { Ledger, openLedger } from "../src/ledger/ledger.js";
import { advisoryRuleSummaryLines, describeAdvisoryRuleRows } from "../src/rules/advisoryRuleLog.js";
import { buildRuleCoverage } from "../src/rules/ruleCoverage.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { trustWorkspace } from "../src/security/workspaceTrust.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { protectedPathGlobs } from "../src/toolhub/protectedPaths.js";
import { signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import type { ToolOutcome } from "../src/tools/toolTypes.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

/**
 * HL-04: a row ADVISORY_RULE_WOULD_APPLY when a native bash call matches the deny pattern `amc rules propose` suggests
 * for an advisory rule, or a native web_fetch call reaches a host rule's host. Real pipeline, real ledger.
 */

const PROTECTED = [...protectedPathGlobs(), "**/.git/**"];
const BASH_DENY = ["(^|\\s)rm\\s+-rf(\\s|$)", "(^|\\s)sudo(\\s|$)", "(^|\\s)curl(\\s|$)", "(^|\\s)wget(\\s|$)"];
const SESSION = "hl04-session";
type Tool = Record<string, unknown>;
function fixture(bash: Tool = {}, extra: Tool[] = []): Record<string, unknown> {
  return { tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] }, deny: { paths: PROTECTED } },
    { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./AGENTS.md", "./src/**"] }, deny: { paths: PROTECTED } },
    { name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: BASH_DENY }, ...bash },
    { name: "web_fetch", actionClass: "NETWORK_EXTERNAL" },
    ...extra
  ] } };
}

let home: string;
const dirs: string[] = [];
const toolsets: { close(): void | Promise<void> }[] = [];
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl04-home-")));
  dirs.push(home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", process.env["AMC_VAULT_PASSPHRASE"] ?? "advisory-rule-log-pass");
});
afterEach(async () => {
  while (toolsets.length > 0) await toolsets.pop()?.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.doUnmock("../src/rules/ruleCoverage.js");
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function signed(dir: string, config: Record<string, unknown>): void {
  writeFileSync(toolsConfigPath(dir), YAML.stringify(config));
  signToolsConfig(dir);
}
/** A workspace the real native toolset runs in, with AGENTS.md, trusted on this machine unless asked not to. */
function workspace(config: Record<string, unknown>, rules: readonly string[], trusted = true): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hl04-")));
  dirs.push(dir);
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, trustBoundaryMode: "isolated" });
  const ledger = openLedger(dir);
  ledger.startSession({ sessionId: SESSION, runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  signed(dir, config);
  writeFileSync(join(dir, "AGENTS.md"), `${rules.join("\n")}\n`);
  if (trusted) trustWorkspace(dir, "command");
  return dir;
}
type Run = (name: string, args: Record<string, unknown>, mode?: "EXECUTE" | "SIMULATE") => Promise<ToolOutcome>;
function runner(dir: string): Run {
  const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: SESSION });
  toolsets.push(toolset);
  let n = 0;
  return (name, args, mode = "SIMULATE") => toolset.pipeline.execute({ name, agentId: "default", arguments: args, requestedMode: mode, callId: `hl04-${n++}` });
}
const events = (dir: string): EvidenceEvent[] => readNativeSessionEvents(dir, SESSION);
const rowEvents = (dir: string) => events(dir).filter(event => event.event_type === "audit" && JSON.parse(event.meta_json).auditType === "ADVISORY_RULE_WOULD_APPLY");
const rows = (dir: string) => rowEvents(dir).map(event => JSON.parse(event.meta_json) as Record<string, unknown>);
const idOf = (dir: string, line = 1) => buildRuleCoverage(dir).rules.find(rule => rule.line === line)!.id;
const expectedOutcome = (outcome: ToolOutcome) => outcome.denied !== null ? "refused" : outcome.ok ? "completed" : "failed";

describe("a row through the real pipeline and the real ledger", () => {
  it("bash `terraform destroy` under an advisory rule: one row naming the rule by id, with no command and no rule text", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const outcome = await runner(dir)("bash", { command: "terraform destroy" });
    const [row, ...more] = rows(dir);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ schemaVersion: "2026-12-03", auditType: "ADVISORY_RULE_WOULD_APPLY", ruleIds: [idOf(dir)], ruleKind: "command", tool: "bash",
      outcome: expectedOutcome(outcome), effectiveMode: "SIMULATE", sessionId: SESSION, agentId: "default", callId: "hl04-0", capReached: false, missedWrites: 0 });
    const event = rowEvents(dir)[0]!;
    const payload = readEventPayload(dir, event);
    const stored = `${event.meta_json}\n${payload.status === "ok" ? payload.bytes.toString("utf8") : ""}`;
    expect(payload.status).toBe("ok");
    for (const secret of ["terraform", "destroy", "Never", "AGENTS"]) expect(stored).not.toContain(secret);
  }, 60_000);

  it("a call refused anyway still gets a row: outcome refused, the stage and the guard label, never the reason", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const outcome = await runner(dir)("bash", { command: "sudo terraform destroy" });
    expect(outcome.denied).toMatchObject({ stage: "guard", guardLabel: "tool-allowlist" });
    expect(rows(dir)).toEqual([expect.objectContaining({ outcome: "refused", denialStage: "guard", denialGuard: "tool-allowlist" })]);
    expect(rowEvents(dir)[0]!.meta_json).not.toMatch(/sudo|deny pattern/);
  }, 60_000);

  it("a web_fetch to the host of a host rule, in any case and with a trailing dot: one host row", async () => {
    const dir = workspace(fixture(), ["Never fetch `https://evil.example.com`."]);
    await runner(dir)("web_fetch", { url: "https://EVIL.example.com./x" });
    expect(rows(dir)).toEqual([expect.objectContaining({ ruleIds: [idOf(dir)], ruleKind: "host", tool: "web_fetch" })]);
    expect(rowEvents(dir)[0]!.meta_json).not.toMatch(/evil/i);
  }, 60_000);

  it("no row: a backed rule, a rule with a condition, a path rule, a subdomain of a host rule", async () => {
    const dir = workspace(fixture(), ["Never run `sudo`.", "Never run `terraform destroy` without asking first.", "Never edit `.env`.",
      "Never fetch `https://evil.example.com`."]);
    const run = runner(dir);
    for (const command of ["sudo ls", "terraform destroy", "echo hi > .env"]) await run("bash", { command });
    await run("web_fetch", { url: "https://api.evil.example.com/x" });
    expect(rows(dir)).toEqual([]);
  }, 60_000);

  it("no row when the folder is not trusted, or when the tools file does not verify", async () => {
    const untrusted = workspace(fixture(), ["Never run `terraform destroy`."], false);
    await runner(untrusted)("bash", { command: "terraform destroy" });
    expect(rows(untrusted)).toEqual([]);
    const unsigned = workspace(fixture(), ["Never run `terraform destroy`."]);
    writeFileSync(toolsConfigPath(unsigned), `${readFileSync(toolsConfigPath(unsigned), "utf8")} `);
    await runner(unsigned)("bash", { command: "terraform destroy" });
    expect(rows(unsigned)).toEqual([]);
  }, 60_000);

  it("a run that edits AGENTS.md first still gets the row: the rules were read when the toolset was built", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const id = idOf(dir);
    const run = runner(dir);
    await run("fs.read", { path: "AGENTS.md" }, "EXECUTE");
    const write = await run("fs.write", { path: "AGENTS.md", content: "Be kind.\n" }, "EXECUTE");
    expect(write.denied).toBeNull();
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("Be kind.\n");
    await run("bash", { command: "terraform destroy" });
    expect(rows(dir).map(row => row.ruleIds)).toEqual([[id]]);
  }, 60_000);

  it("at most 50 rows per toolset; the 50th says so and nothing follows", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const run = runner(dir);
    for (let index = 0; index < 51; index += 1) await run("bash", { command: "terraform destroy" });
    const written = rows(dir);
    expect(written).toHaveLength(50);
    expect(written.map(row => row.capReached)).toEqual([...Array.from({ length: 49 }, () => false), true]);
  }, 240_000);
});

describe("the same notion as amc rules propose", () => {
  it("a row is written exactly when the proposed entry, pasted and signed in a twin, makes the pipeline refuse the line by that pattern", async () => {
    const lines = ["terraform destroy", "TERRAFORM  destroy -auto-approve", "bash -c 'terraform destroy'", "cd infra && terraform destroy",
      "terraform destroy $(date)", "(terraform destroy)", "terraform plan", "echo terraformdestroy", "echo terraform destroy", "terraform destroy-all"];
    const config = fixture({ deny: { argvRegexDenylist: [] } });
    const twin = workspace(config, ["Never run `terraform destroy`."]);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
    const program = new Command().exitOverride();
    registerRulesCommands(program);
    await program.parseAsync(["node", "amc", "rules", "propose", twin, "--json"]);
    vi.mocked(console.log).mockRestore();
    const entry = (JSON.parse(out.join("\n")) as { entry: { yaml: string; addedPatterns: string[] } }).entry;
    const file = YAML.parse(readFileSync(toolsConfigPath(twin), "utf8")) as { tools: { allowedTools: { name: string }[] } };
    file.tools.allowedTools = file.tools.allowedTools.map(tool => tool.name === "bash" ? (YAML.parse(entry.yaml) as { name: string }[])[0]! : tool);
    signed(twin, file);
    const refusedInTwin = runner(twin);
    const dir = workspace(config, ["Never run `terraform destroy`."]);
    const run = runner(dir);
    const table: string[] = [];
    for (const line of lines) {
      const before = rows(dir).length;
      await run("bash", { command: line });
      const logged = rows(dir).length > before;
      const reason = String((await refusedInTwin("bash", { command: line })).denied?.reason ?? "");
      table.push(`${line} -> row ${logged}, twin ${reason.slice(0, 60)}`);
      expect(logged, line).toBe(reason.includes(`deny pattern: ${entry.addedPatterns[0]}`));
    }
    console.info(`HL-04 same-notion table:\n${table.join("\n")}`);
    expect(table.filter(line => line.includes("row true")).length).toBeGreaterThanOrEqual(4);
  }, 240_000);
});

describe("a failed write never stops the run and is not silent", () => {
  it("the append that throws: the call keeps its outcome, the next call runs, one stderr line, the next row counts it", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const run = runner(dir);
    expect((await run("bash", { command: "echo warm" })).denied).toBeNull();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(Ledger.prototype, "appendEvidence").mockImplementationOnce(() => { throw new Error("disk \u001b[2J full"); });
    const failed = await run("bash", { command: "terraform destroy" });
    expect([failed.ok, failed.denied]).toEqual([true, null]);
    const next = await run("bash", { command: "terraform destroy" });
    expect(next.denied).toBeNull();
    const lines = stderr.mock.calls.map(([chunk]) => String(chunk));
    stderr.mockRestore();
    expect(lines.filter(line => line.includes("advisory rule"))).toEqual([
      "AMC could not record that an advisory rule's pattern matched a bash call (disk \\u001b[2J full). The run continues; later failures are counted on the next row that is written.\n"]);
    expect(rows(dir).map(row => [row.callId, row.missedWrites])).toEqual([["hl04-2", 1]]);
  }, 60_000);

  it("rules that cannot be read: construction is silent, one stderr line at the first bash call, and no row", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    vi.resetModules();
    vi.doMock("../src/rules/ruleCoverage.js", async original => ({
      ...await original<typeof import("../src/rules/ruleCoverage.js")>(), buildRuleCoverage: () => { throw new Error("cannot read"); } }));
    const { advisoryRuleLog } = await import("../src/rules/advisoryRuleLog.js");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const appended: unknown[] = [];
    const log = advisoryRuleLog({ workspace: dir, sessionId: () => SESSION, append: row => appended.push(row) });
    expect(stderr).not.toHaveBeenCalled();
    const call = { token: "t", callId: "c", rootCallId: "c", name: "bash", agentId: "default", workspace: dir, actionClass: "WRITE_HIGH", requestedMode: "SIMULATE",
      effectiveMode: "SIMULATE", arguments: { command: "terraform destroy" }, parentToken: null } as const;
    const outcome = { ok: true, exitCode: 0, timedOut: false, denied: null, output: "", bytes: 0 };
    log.observe({ ...call, name: "fs.read" }, outcome);
    expect(stderr).not.toHaveBeenCalled();
    log.observe(call, outcome);
    log.observe(call, outcome);
    expect(stderr.mock.calls.map(([chunk]) => String(chunk))).toEqual([
      "AMC could not read the rules in this folder's instruction files (cannot read); no call in this run is compared with them.\n"]);
    expect(appended).toEqual([]);
  });
});

describe("where a row is shown", () => {
  it("session show lines and JSON, the run summary, an id no longer found, and the cap and missed-write lines, escaped", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy` \u001b[2J now."]);
    const id = idOf(dir);
    await runner(dir)("bash", { command: "terraform destroy" });
    const shown = describeAdvisoryRuleRows(dir, events(dir), SESSION);
    expect(shown.lines[0]).toBe(`Advisory rule ${id} (AGENTS.md:1, "Never run \`terraform destroy\` \\u001b[2J now."): the pattern amc rules propose suggests for the rule matched the call bash hl04-0 (completed, SIMULATE).`);
    expect(shown.lines.at(-1)).toBe("Only native bash and web_fetch calls are compared with advisory rules, so no row does not mean a rule was followed.");
    expect(shown.json).toEqual({ rules: [{ ruleId: id, found: true, file: "AGENTS.md", line: 1, text: "Never run `terraform destroy` \u001b[2J now.",
      calls: [{ callId: "hl04-0", tool: "bash", outcome: "completed", effectiveMode: "SIMULATE", denialGuard: null }] }], capReached: false, missedWrites: 0 });
    for (const line of [...shown.lines, ...advisoryRuleSummaryLines(events(dir), SESSION)]) {
      expect(line).not.toMatch(/did what|forbids|\bran\b/);
      expect(line).not.toContain("\u001b");
    }
    expect(advisoryRuleSummaryLines(events(dir), SESSION)).toEqual([
      `Advisory rules: the pattern amc rules propose suggests for a rule matched 1 call(s) in this run (${id}). Details: amc session show ${SESSION}`,
      "Only native bash and web_fetch calls are compared with advisory rules, so no row does not mean a rule was followed."]);
    writeFileSync(join(dir, "AGENTS.md"), "Be kind.\n");
    expect(describeAdvisoryRuleRows(dir, events(dir), SESSION).lines[0]).toContain(`Advisory rule ${id} (no longer found in the instruction files): the pattern`);
    const capped = [...events(dir)].map(event => event.meta_json.includes("ADVISORY_RULE_WOULD_APPLY")
      ? { ...event, meta_json: JSON.stringify({ ...JSON.parse(event.meta_json), capReached: true, missedWrites: 2 }) } : event);
    expect(describeAdvisoryRuleRows(dir, capped, SESSION).lines).toEqual(expect.arrayContaining([
      "Advisory-rule logging stopped at 50 rows in one run; later calls in that run were not compared.", "2 advisory-rule row(s) could not be written."]));
    expect(describeAdvisoryRuleRows(dir, [], SESSION)).toEqual({ lines: [], json: { rules: [], capReached: false, missedWrites: 0 } });
  }, 60_000);
});
