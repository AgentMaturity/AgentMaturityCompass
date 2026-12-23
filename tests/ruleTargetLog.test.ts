import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { Ledger, openLedger } from "../src/ledger/ledger.js";
import { describeRuleTargetRows, ruleTargetSummaryLines } from "../src/rules/ruleTargetLog.js";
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
 * HL-04: a row RULE_TARGET_MATCHED when a native bash call matches the deny pattern `amc rules propose` makes for a
 * command read from a code span that the tools policy does not refuse, or a native web_fetch call reaches such a host.
 * Real pipeline, real ledger.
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
  vi.stubEnv("AMC_VAULT_PASSPHRASE", process.env["AMC_VAULT_PASSPHRASE"] ?? "rule-target-log-pass");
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
const rowEvents = (dir: string) => events(dir).filter(event => event.event_type === "audit" && JSON.parse(event.meta_json).auditType === "RULE_TARGET_MATCHED");
const rows = (dir: string) => rowEvents(dir).map(event => JSON.parse(event.meta_json) as Record<string, unknown>);
const idOf = (dir: string, line = 1) => buildRuleCoverage(dir).sentences.find(rule => rule.line === line)!.id;
const expectedOutcome = (outcome: ToolOutcome) => outcome.denied !== null ? "refused" : outcome.ok ? "completed" : "failed";

describe("a row through the real pipeline and the real ledger", () => {
  it("bash `terraform destroy`, read from a sentence and not refused: one row naming the sentence by id, with no command and no sentence text", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const outcome = await runner(dir)("bash", { command: "terraform destroy" });
    const [row, ...more] = rows(dir);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ schemaVersion: "2026-12-03", auditType: "RULE_TARGET_MATCHED", sentenceIds: [idOf(dir)], targetKind: "command", tool: "bash",
      outcome: expectedOutcome(outcome), effectiveMode: "SIMULATE", sessionId: SESSION, agentId: "default", callId: "hl04-0", capReached: false, missedWrites: 0 });
    const event = rowEvents(dir)[0]!;
    const payload = readEventPayload(dir, event);
    const stored = `${event.meta_json}\n${payload.status === "ok" ? payload.bytes.toString("utf8") : ""}`;
    expect(payload.status).toBe("ok");
    for (const secret of ["terraform", "destroy", "Never", "AGENTS"]) expect(stored).not.toContain(secret);
  }, 60_000);

  it("the pattern is matched against the call's command arguments joined, so `terraform` with argv `destroy` gets a row too", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const run = runner(dir);
    await run("bash", { command: "terraform", argv: ["destroy"] });
    await run("bash", { command: "echo", argv: ["terraform", "destroy"] });
    expect(rows(dir).map(row => row.callId)).toEqual(["hl04-0"]);
    expect(describeRuleTargetRows(dir, events(dir), SESSION).lines[0]).toMatch(/: a deny pattern made from that command, the way amc rules propose makes one, matched the call\.$/);
  }, 60_000);

  it("a command argument next to the command that is not text does not hide a refused call from its row", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const outcome = await runner(dir)("bash", { command: "terraform destroy", argv: { n: 1 } });
    expect(outcome.denied).not.toBeNull();
    expect(rows(dir)).toEqual([expect.objectContaining({ sentenceIds: [idOf(dir)], targetKind: "command", outcome: "refused" })]);
  }, 60_000);

  it("a command argument next to the command that is not text does not hide a call that is not refused from its row", async () => {
    const dir = workspace(fixture({ deny: { argvRegexDenylist: [] } }), ["Never run `terraform destroy`."]);
    const outcome = await runner(dir)("bash", { command: "terraform destroy", args: 7 });
    expect(outcome.denied).toBeNull();
    expect(rows(dir)).toEqual([expect.objectContaining({ sentenceIds: [idOf(dir)], targetKind: "command", outcome: expectedOutcome(outcome) })]);
  }, 60_000);

  it("a call refused anyway still gets a row: outcome refused, the stage and the guard label, never the reason", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    const outcome = await runner(dir)("bash", { command: "sudo terraform destroy" });
    expect(outcome.denied).toMatchObject({ stage: "guard", guardLabel: "tool-allowlist" });
    expect(rows(dir)).toEqual([expect.objectContaining({ outcome: "refused", denialStage: "guard", denialGuard: "tool-allowlist" })]);
    expect(rowEvents(dir)[0]!.meta_json).not.toMatch(/sudo|deny pattern/);
  }, 60_000);

  it("a web_fetch to a host read from a sentence, in any case and with a trailing dot: one host row", async () => {
    const dir = workspace(fixture(), ["Never fetch `https://evil.example.com`."]);
    await runner(dir)("web_fetch", { url: "https://EVIL.example.com./x" });
    expect(rows(dir)).toEqual([expect.objectContaining({ sentenceIds: [idOf(dir)], targetKind: "host", tool: "web_fetch" })]);
    expect(rowEvents(dir)[0]!.meta_json).not.toMatch(/evil/i);
  }, 60_000);

  it("no row: a REFUSED command, a condition word, a path, a state word, a subdomain of a host read", async () => {
    const dir = workspace(fixture(), ["Never run `sudo`.", "Never run `terraform destroy` without asking first.", "Never edit `.env`.",
      "Never fetch `https://evil.example.com`.", "Never run `make deploy` in production."]);
    const run = runner(dir);
    for (const command of ["sudo ls", "terraform destroy", "echo hi > .env", "make deploy"]) await run("bash", { command });
    await run("web_fetch", { url: "https://api.evil.example.com/x" });
    expect(rows(dir)).toEqual([]);
  }, 60_000);

  it("a sentence with one REFUSED and one NOT REFUSED command: only the command the tools policy does not refuse is compared", async () => {
    const dir = workspace(fixture(), ["Never run `sudo` or `terraform apply`."]);
    const run = runner(dir);
    await run("bash", { command: "sudo ls" });
    expect(rows(dir)).toEqual([]);
    await run("bash", { command: "terraform apply" });
    expect(rows(dir)).toEqual([expect.objectContaining({ sentenceIds: [idOf(dir)], targetKind: "command" })]);
  }, 60_000);

  it("a command bash refuses and process.spawn runs: NOT PROPOSED by amc rules propose, and still compared with the pattern it makes", async () => {
    const dir = workspace(fixture({}, [{ name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["sudo"] } }]), ["Never run `sudo`."]);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
    const program = new Command().exitOverride();
    registerRulesCommands(program);
    await program.parseAsync(["node", "amc", "rules", "propose", dir, "--json"]);
    vi.mocked(console.log).mockRestore();
    expect((JSON.parse(out.join("\n")) as { sentences: { result: string }[] }).sentences.map(one => one.result)).toEqual(["not_proposed"]);
    await runner(dir)("bash", { command: "sudo ls" });
    expect(rows(dir)).toHaveLength(1);
    expect(describeRuleTargetRows(dir, events(dir), SESSION).lines[0]).toMatch(/: a deny pattern made from that command, the way amc rules propose makes one, matched the call\.$/);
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
    expect(rows(dir).map(row => row.sentenceIds)).toEqual([[id]]);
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
    expect(lines.filter(line => line.includes("could not record"))).toEqual([
      "AMC could not record that a bash call matched a command or host read from the instruction files (disk \\u001b[2J full). The run continues; later failures are counted on the next row that is written.\n"]);
    expect(rows(dir).map(row => [row.callId, row.missedWrites])).toEqual([["hl04-2", 1]]);
  }, 60_000);

  it("instruction files that cannot be read: construction is silent, one stderr line at the first bash call, and no row", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy`."]);
    vi.resetModules();
    vi.doMock("../src/rules/ruleCoverage.js", async original => ({
      ...await original<typeof import("../src/rules/ruleCoverage.js")>(), buildRuleCoverage: () => { throw new Error("cannot read"); } }));
    const { ruleTargetLog } = await import("../src/rules/ruleTargetLog.js");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const appended: unknown[] = [];
    const log = ruleTargetLog({ workspace: dir, sessionId: () => SESSION, append: row => appended.push(row) });
    expect(stderr).not.toHaveBeenCalled();
    const call = { token: "t", callId: "c", rootCallId: "c", name: "bash", agentId: "default", workspace: dir, actionClass: "WRITE_HIGH", requestedMode: "SIMULATE",
      effectiveMode: "SIMULATE", arguments: { command: "terraform destroy" }, parentToken: null } as const;
    const outcome = { ok: true, exitCode: 0, timedOut: false, denied: null, output: "", bytes: 0 };
    log.observe({ ...call, name: "fs.read" }, outcome);
    expect(stderr).not.toHaveBeenCalled();
    log.observe(call, outcome);
    log.observe(call, outcome);
    expect(stderr.mock.calls.map(([chunk]) => String(chunk))).toEqual([
      "AMC could not read the commands and hosts in this folder's instruction files (cannot read), so this set of tools compares no call with them.\n"]);
    expect(appended).toEqual([]);
  });
});

describe("where a row is shown", () => {
  it("session show lines and JSON, the run summary, an id no longer found, and the cap and missed-write lines, escaped", async () => {
    const dir = workspace(fixture(), ["Never run `terraform destroy` \u001b[2J now."]);
    const id = idOf(dir);
    await runner(dir)("bash", { command: "terraform destroy" });
    const shown = describeRuleTargetRows(dir, events(dir), SESSION);
    expect(shown.lines[0]).toBe(`A command AMC read from AGENTS.md:1 ("Never run \`terraform destroy\` \\u001b[2J now.") matched the call bash hl04-0 (completed, SIMULATE): `
      + "a deny pattern made from that command, the way amc rules propose makes one, matched the call.");
    expect(shown.lines.at(-1)).toBe(COMPARED);
    expect(shown.json).toEqual({ sentences: [{ id, found: true, file: "AGENTS.md", line: 1, text: "Never run `terraform destroy` \u001b[2J now.",
      calls: [{ callId: "hl04-0", tool: "bash", targetKind: "command", outcome: "completed", effectiveMode: "SIMULATE", denialGuard: null }] }], capReached: false, missedWrites: 0 });
    for (const line of [...shown.lines, ...ruleTargetSummaryLines(events(dir), SESSION)]) {
      expect(line).not.toMatch(/did what|forbids|\bran\b/);
      expect(line).not.toContain("\u001b");
    }
    expect(ruleTargetSummaryLines(events(dir), SESSION)).toEqual([
      `Commands and hosts AMC read from instruction files matched call(s) in this session (${id}). Details: amc session show ${SESSION}`, COMPARED]);
    writeFileSync(join(dir, "AGENTS.md"), "Be kind.\n");
    // The id alone: the file may be gone, oversize or unreadable, and the line does not say which.
    const gone = describeRuleTargetRows(dir, events(dir), SESSION);
    expect(gone.lines[0]).toBe(`A command AMC read from ${id} matched the call `
      + "bash hl04-0 (completed, SIMULATE): a deny pattern made from that command, the way amc rules propose makes one, matched the call.");
    expect(gone.json.sentences).toEqual([expect.objectContaining({ id, found: false })]);
    const capped = [...events(dir)].map(event => event.meta_json.includes("RULE_TARGET_MATCHED")
      ? { ...event, meta_json: JSON.stringify({ ...JSON.parse(event.meta_json), capReached: true, missedWrites: 2 }) } : event);
    expect(describeRuleTargetRows(dir, capped, SESSION).lines).toEqual(expect.arrayContaining([
      "Matching calls were recorded up to 50 rows for one set of tools; later calls of that set of tools were not compared.", "2 row(s) of matching calls could not be written."]));
    expect(describeRuleTargetRows(dir, [], SESSION)).toEqual({ lines: [], json: { sentences: [], capReached: false, missedWrites: 0 } });
  }, 60_000);
  it("a sentence text over 160 characters is shown with the cut mark; one of 160 is shown whole", async () => {
    const sentence = (n: number, command: string) => { const head = `Never run \`${command}\` `; return `${head}${"y".repeat(n - head.length - 1)}.`; };
    const dir = workspace(fixture(), [sentence(160, "terraform destroy"), sentence(161, "terraform apply")]);
    const run = runner(dir);
    await run("bash", { command: "terraform destroy" });
    await run("bash", { command: "terraform apply" });
    const lines = describeRuleTargetRows(dir, events(dir), SESSION).lines;
    expect(lines[0]).toContain(`AGENTS.md:1 ("${sentence(160, "terraform destroy")}")`);
    expect(lines[1]).toContain(`AGENTS.md:2 ("${sentence(161, "terraform apply").slice(0, 160)} ... (cut)")`);
  }, 60_000);
  it("a host row says the call's URL has that host", async () => {
    const dir = workspace(fixture(), ["Never fetch `https://evil.example.com/x`."]);
    const outcome = await runner(dir)("web_fetch", { url: "https://evil.example.com/y" });
    expect(describeRuleTargetRows(dir, events(dir), SESSION).lines[0]).toBe("A host AMC read from AGENTS.md:1 (\"Never fetch `https://evil.example.com/x`.\") "
      + `matched the call web_fetch hl04-0 (${expectedOutcome(outcome)}, SIMULATE): the call's URL has that host.`);
  }, 60_000);
});
const COMPARED = "Only native bash and web_fetch calls are compared, and only with commands and hosts the tools policy does not refuse. "
  + "AMC did not understand the sentences: a row does not mean a rule was broken, and no row does not mean one was followed.";

/* ---------- The wording guard (FLOOR): nothing printed or stored says anything about a rule ---------- */

const BANNED_WORDS = /backed|advisory|not checkable|enforce|covered|no control|needs judgment|would apply/i;
/** FLOOR2 test 3: the claim and the statements about a sentence are gone from every printed string. */
const BANNED_FLOOR2 = "would be refused|still not refused|has a condition word|word for an environment or a state";
/** The sentences the last re-check (2026-12-03) found false and that were deleted: none may come back, in a printed line, a document or a changeset. */
const BANNED_CUT = ["can get a proposal", "after you sign this entry", "no longer in the instruction files", "sentence is no longer there", "with nothing but the verb",
  "with no command or host read", "with one of the (?:condition|set-aside) words", "without one of the set-aside words", "sentences that hold one of the condition words",
  "holds none of the condition words", "matched \\d+ call", "number of matching calls", "after `&&`", "inside `bash -c`", "prints 12", "past the 12",
  "run (?:the command )?again for (?:them|the rest)", "names those tools", "with the deciding tools", "can still run it or reach it", "each tool that can still reach",
  "two counters", "another name for the machine, a port", "the same counts", "after the span are not read", "does not read the words before", "proposes nothing for it",
  // Found by the one pass after the cut (2026-12-03): what a deleted clause left over-broad.
  "and prints REFUSED \\(every listed tool", "names the allowlist entry that admits it", "file, line and text read from the instruction files now"].join("|");
const BANNED_PRINTED = new RegExp(`${BANNED_WORDS.source}|${BANNED_FLOOR2}|${BANNED_CUT}`, "i");
const BANNED_KEYS = /backed|advisory|share/i;
/** Every key of a JSON value, at any depth, and every string value of an `auditType` key. */
function keysOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) keysOf(item, out);
  else if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      out.push(key);
      if (key === "auditType" && typeof inner === "string") out.push(inner);
      keysOf(inner, out);
    }
  }
  return out;
}

describe("the wording guard", () => {
  it("HL-01's section, amc rules propose (text, JSON, help) and the session lines hold no word about a rule being backed, advisory or covered", async () => {
    const { renderRuleCoverage, ruleCoverageHarnessLine } = await import("../src/rules/ruleCoverage.js");
    const { trustNativeCommandHooks } = await import("../src/extensions/nativeCommandHookConfig.js");
    const { sha256Hex } = await import("../src/utils/hash.js");
    const token = ["ghp", "_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    const lines = ["Never run `sudo`.", "Never run `terraform destroy`.", "Never run `git push origin`.", "Never connect to `https://evil.example.com`.",
      "Never ever run `sudo`.", "Never edit `.env`.", "Never run `sudo` unless asked.", "Never run `curl` in production.", "Only run `make deploy` from the root.",
      `Never run \`deploy ${token}\`.`, ...Array.from({ length: 12 }, (_, i) => `Never run \`deploy-${i}\`.`)];
    const config = fixture({ why: "kept as written" }, [{ name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true },
      { name: "process.spawn", actionClass: "WRITE_HIGH", allow: { binariesAllowlist: ["git"] } }, { name: "git.push", actionClass: "DEPLOY" }]);
    const dir = workspace(config, lines, false);
    writeFileSync(join(dir, "CLAUDE.md"), `Never run \`sudo\`.\n${"x".repeat(70 * 1024)}\n`);
    writeFileSync(join(dir, ".amc/hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "bash", hooks: [{ type: "command", command: "/usr/bin/true" }] }] } }));
    trustNativeCommandHooks(dir, sha256Hex(readFileSync(join(dir, ".amc/hooks.json"))));
    const blanket = workspace({ tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "http.fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["api.github.com"] }, denyByDefault: true }] } },
      ["Never run `npm publish`.", "Never connect to `https://evil.example.com`."]);
    const unsigned = workspace(config, lines);
    writeFileSync(toolsConfigPath(unsigned), `${readFileSync(toolsConfigPath(unsigned), "utf8")} `);
    const texts: string[] = [], jsons: unknown[] = [];
    for (const one of [dir, blanket, unsigned]) {
      const coverage = buildRuleCoverage(one);
      texts.push(...renderRuleCoverage(coverage), ruleCoverageHarnessLine(coverage));
      jsons.push(coverage);
      const out: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
      for (const json of [false, true]) {
        const program = new Command().exitOverride();
        registerRulesCommands(program);
        await program.parseAsync(["node", "amc", "rules", "propose", one, ...(json ? ["--json"] : [])]);
        if (json) jsons.push(JSON.parse(out.pop()!));
      }
      log.mockRestore();
      texts.push(...out);
    }
    texts.push(ruleCoverageHarnessLine({ error: "x" }));
    const help = new Command();
    registerRulesCommands(help);
    texts.push(help.commands.map(command => [command.helpInformation(), ...command.commands.map(sub => sub.helpInformation())].join("\n")).join("\n"));
    // Rows, through the real pipeline: a bash and a web_fetch call that match, then the shown lines (found, no longer found, cap, missed).
    trustWorkspace(dir, "command");
    const run = runner(dir);
    await run("bash", { command: "terraform destroy" });
    await run("web_fetch", { url: "https://evil.example.com/x" });
    const shown = describeRuleTargetRows(dir, events(dir), SESSION);
    expect(shown.lines.length).toBeGreaterThan(2);
    texts.push(...shown.lines, ...ruleTargetSummaryLines(events(dir), SESSION));
    jsons.push(shown.json, ...rows(dir));
    writeFileSync(join(dir, "AGENTS.md"), "Be kind.\n");
    const capped = events(dir).map(event => event.event_type === "audit" && /"sentenceIds"/.test(event.meta_json)
      ? { ...event, meta_json: JSON.stringify({ ...JSON.parse(event.meta_json), capReached: true, missedWrites: 2 }) } : event);
    texts.push(...describeRuleTargetRows(dir, capped, SESSION).lines);
    const printed = texts.join("\n");
    for (const kind of ["REFUSED ", "NOT REFUSED ", "NOT CHECKED ", "only by a blanket control", "  deny pattern ^", "    Today: ", "no pattern is proposed",
      "outright", "AMC does not read what it means", "the first rule word AMC found in this sentence is not never", "A hook on bash", "Not read: CLAUDE.md", "not trusted", "Not assessed", "AMC read from r_", "50 rows", "could not be written", "Not printed here: "]) {
      expect(printed, kind).toContain(kind);
    }
    expect(printed.split("\n").filter(text => BANNED_PRINTED.test(text))).toEqual([]);
    expect(keysOf(jsons).filter(key => BANNED_KEYS.test(key) || key.includes("ADVISORY"))).toEqual([]);
    expect(printed).not.toContain(token);
  }, 240_000);
});

// release:prepare consumes the source files. Each retained summary names its slug and begins one full changelog entry.
function ruleReleaseNotes(root: string): string[] {
  const slugs = ["hl01-rule-targets", "hl03-rules-propose", "hl04-rule-target-log"];
  const files = slugs.map(slug => join(root, ".changeset", slug + ".md"));
  const notes = readFileSync(join(root, "docs/releases/2.0.0.md"), "utf8").split(/\r?\n/);
  const summaries = slugs.map(slug => {
    const tag = " <!-- (`" + slug + "`) -->";
    const matches = notes.filter(line => line.startsWith("- ") && line.endsWith(tag));
    expect(matches, slug).toHaveLength(1);
    const summary = matches[0]!.slice(2, -tag.length);
    expect(summary.trim().length, slug).toBeGreaterThan(0);
    return summary;
  });
  if (files.some(file => existsSync(file))) return [...summaries, ...files.map(file => readFileSync(file, "utf8"))];
  const release = readFileSync(join(root, "CHANGELOG.md"), "utf8").replaceAll("\r\n", "\n").split(/^(?=## )/m).find(part => part.startsWith("## 2.0.0\n"));
  expect(release, "Full 2.0.0 changelog").toBeDefined();
  const entries = release!.split(/^(?=- |### )/m).filter(item => item.startsWith("- ")).map(item => item.replace(/^- (?:[0-9a-f]+: )?/, ""));
  return [...summaries, ...summaries.map(summary => {
    const matches = entries.filter(item => item.startsWith(summary));
    expect(matches, summary).toHaveLength(1);
    return matches[0]!;
  })];
}

describe("the wording guard over the documents", () => {
  it.each(["draft", "versioned"])("checks the full %s entries in a CRLF checkout", state => {
    const names = ["hl01-rule-targets", "hl03-rules-propose", "hl04-rule-target-log"];
    const lines = names.map((name, i) => "- Summary " + i + ". <!-- (`" + name + "`) -->");
    mkdirSync(join(home, "docs/releases"), { recursive: true });
    writeFileSync(join(home, "docs/releases/2.0.0.md"), lines.join("\r\n") + "\r\n");
    const entries = names.map((_, i) => "Summary " + i + ".\r\n\r\n  Detail " + i + ".");
    if (state === "draft") {
      mkdirSync(join(home, ".changeset"), { recursive: true });
      names.forEach((name, i) => writeFileSync(join(home, ".changeset", name + ".md"), entries[i]!));
    } else {
      writeFileSync(join(home, "CHANGELOG.md"), "## 2.0.0\r\n\r\n### Patch Changes\r\n\r\n- " +
        entries.join("\r\n\r\n- ") + "\r\n\r\n## 1.1.1\r\n- Summary 0.\r\n");
    }
    const notes = ruleReleaseNotes(home);
    expect(notes.slice(0, 3)).toEqual(["Summary 0.", "Summary 1.", "Summary 2."]);
    expect(notes.slice(3).map(note => note.trim().split(/\r?\n/).at(-1))).toEqual(["  Detail 0.", "  Detail 1.", "  Detail 2."]);
  });

  it("the three sections of docs/AGENT_CONFIG_SECURITY.md, the harness record line and the three release entries hold no word about a rule being backed, advisory or covered", () => {
    const doc = readFileSync(join(process.cwd(), "docs/AGENT_CONFIG_SECURITY.md"), "utf8");
    const start = doc.indexOf("## Commands and hosts in instruction files");
    expect(start).toBeGreaterThan(0);
    const sections = doc.slice(start);
    for (const heading of ["## Proposing deny patterns for commands read from instruction files", "## Calls that matched a command or host read from an instruction file"]) {
      expect(sections).toContain(heading);
    }
    const full = readFileSync(join(process.cwd(), "docs/HARNESS_RECORD.md"), "utf8");
    // The record doc names the Enforce product elsewhere; only its paragraph on this line is checked.
    const record = full.slice(full.indexOf("It also prints"), full.indexOf("so no digest includes it."));
    expect(record).toContain("rule targets");
    const changesets = ruleReleaseNotes(process.cwd());
    for (const text of [sections, record, ...changesets]) expect(text.split("\n").filter(line => BANNED_PRINTED.test(line))).toEqual([]);
    expect(`${sections}${changesets.join("")}`).not.toMatch(/ADVISORY_RULE|ruleCoverage|advisoryRules|ruleKind|ruleIds|stateWord/);
  });
});
