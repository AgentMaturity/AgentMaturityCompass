/**
 * HP-28 and HP-25 tighten-only check: the decisions base feeaef7cc took, reproduced by every later build.
 *
 * `tests/fixtures/hooks/base-decisions.json` was recorded by this file on feeaef7cc (AMC_RECORD_HOOKS_BASELINE=1) before
 * any HP-28 or HP-25 source change. It holds, for every hook answer in ANSWERS, the PreToolUse decision (prepare, then
 * the synchronous guard), the UserPromptSubmit decision and the observe reports for PostToolUse and Stop; the decision
 * for a hooks file that names each event base did not parse; and the reading and narrowing of agent definitions that
 * use none of the new fields. Digests and absolute paths are replaced by placeholders so the file is the same on every
 * machine. A later build may add evidence rows; it may not change one decision here.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { NativeCommandHooks } from "../src/extensions/nativeCommandHooks.js";
import { applyAgentDefinition, readAgentDefinitions } from "../src/agent/agentDefinitions.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const BASELINE = resolve("tests/fixtures/hooks/base-decisions.json");
const roots: string[] = [];
afterAll(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** What each hook script does, whatever event it is run for. */
const ANSWERS: Readonly<Record<string, string>> = {
  "exit0-empty": "process.exit(0)",
  "exit0-plain": "console.log('checking the call')",
  "allow": "console.log(JSON.stringify({ decision: 'allow' }))",
  "approve": "console.log(JSON.stringify({ decision: 'approve' }))",
  "specific-allow": "console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow' } }))",
  "deny": "console.log(JSON.stringify({ decision: 'deny', reason: 'not on this branch' }))",
  "block": "console.log(JSON.stringify({ decision: 'block' }))",
  "specific-deny": "console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'policy says no' } }))",
  "ask": "console.log(JSON.stringify({ decision: 'ask' }))",
  "specific-ask": "console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask' } }))",
  "continue-false": "console.log(JSON.stringify({ continue: false, stopReason: 'stop here' }))",
  "updated-input": "console.log(JSON.stringify({ hookSpecificOutput: { updatedInput: { path: 'y' } } }))",
  "additional-context": "console.log(JSON.stringify({ additionalContext: 'extra' }))",
  "malformed-json": "process.stdout.write('{\"decision\":')",
  "json-array": "console.log('[1,2]')",
  "exit1": "process.exit(1)",
  "exit2": "process.stderr.write('nope from the hook\\n'); process.exit(2)",
  "timeout": "setTimeout(() => {}, 5000)"
};
const UNPARSED_ON_BASE = ["PermissionRequest", "PostCompact", "SubagentStart"] as const;

/** Digests and machine paths out, so the fixture is portable. */
const normal = (value: unknown): unknown => value === undefined ? null
  : JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{64}/g, "<sha256>").replaceAll(tmpdir(), "<tmp>").replaceAll(realpathSync(tmpdir()), "<tmp>"));

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-base-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-base-home-")));
  roots.push(root, home);
  vi.stubEnv("AMC_HOME", home);
  mkdirSync(join(root, ".amc", "hooks"), { recursive: true });
  trustFolderForTest(root);
  return root;
}
function install(root: string, hooks: Record<string, unknown>): void {
  writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks }));
  const load = loadNativeCommandHooks(root);
  if (load.status === "trusted" || load.status === "untrusted") trustNativeCommandHooks(root, load.mark);
}
const runtime = (root: string): NativeCommandHooks => {
  const load = loadNativeCommandHooks(root);
  if (load.status === "absent") throw new Error("fixture has no hooks.json");
  return new NativeCommandHooks(load, { workspace: root, sessionId: () => "session-1" });
};
const execution = (root: string) => ({ token: "t", callId: "call-1", rootCallId: "call-1", name: "fs.write", agentId: "default", workspace: root,
  actionClass: "WRITE_LOW" as const, requestedMode: "EXECUTE" as const, effectiveMode: "EXECUTE" as const, arguments: { path: "x" }, parentToken: null });

async function decisionsFor(script: string): Promise<Record<string, unknown>> {
  const root = workspace();
  writeFileSync(join(root, ".amc", "hooks", "answer.js"), script);
  const handler = [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/answer.js"], timeout: 1 }] }];
  install(root, { PreToolUse: handler, UserPromptSubmit: handler, PostToolUse: handler, Stop: handler });
  const hooks = runtime(root), call = execution(root);
  await hooks.prepare(call);
  const preToolUse = hooks.guard(call);
  const userPromptSubmit = await hooks.promptSubmit("deploy now");
  const postToolUse = await hooks.observe({ kind: "tool-end", turn: 1, step: 1, toolName: "fs.write", callId: "call-1", ok: true, outputSha256: "0".repeat(64), outputBytes: 2 });
  const stop = await hooks.observe({ kind: "turn-end", turn: 1 });
  return normal({ preToolUse, userPromptSubmit, postToolUse: postToolUse.map(report => report.code), stop: stop.map(report => report.code) }) as Record<string, unknown>;
}

async function unparsedEventDecision(event: string): Promise<unknown> {
  const root = workspace();
  writeFileSync(join(root, ".amc", "hooks", "answer.js"), "process.exit(0)");
  install(root, { [event]: [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/answer.js"] }] }] });
  const hooks = runtime(root), call = execution(root);
  await hooks.prepare(call);
  return normal({ status: loadNativeCommandHooks(root).status, preToolUse: hooks.guard(call) !== undefined ? "deny" : "allow" });
}

const DEFINITION_FILES: Readonly<Record<string, string>> = {
  reviewer: "---\nname: reviewer\ndescription: reviews a diff\ntools: fs.read, grep\nscope: READ_ONLY\ntimeoutMs: 60000\nmaxSteps: 4\nmodel: inherit\n---\nRead only.\n",
  plain: "---\nname: plain\ndescription: no narrowing\n---\nDo the task.\n",
  picky: "---\nname: picky\ndescription: picks a model\nmodel: gpt-5\n---\nx\n",
  modey: "---\nname: modey\ndescription: names a permission mode\npermissionMode: plan\n---\nx\n",
  skilly: "---\nname: skilly\ndescription: names skills\nskills: lint\n---\nx\n",
  forky: "---\nname: forky\ndescription: names a fork mode\nfork: fresh\n---\nx\n"
};

function definitionDecisions(): unknown {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp25-base-")));
  roots.push(dir);
  for (const [name, body] of Object.entries(DEFINITION_FILES)) writeFileSync(join(dir, `${name}.md`), body);
  const catalog = readAgentDefinitions([dir]);
  const request = { runAs: "child", goal: "Review src/a.ts.", delegationScope: ["READ_ONLY", "WRITE_LOW"], stopConditions: ["timeout-ms:90000"] };
  const applied = [...catalog.definitions.values()].map(definition => applyAgentDefinition(request, definition));
  return normal({ definitions: [...catalog.definitions.values()].map(({ sourcePath: _path, ...rest }) => rest),
    problems: catalog.problems.map(({ sourcePath: _path, ...rest }) => rest), applied });
}

async function record(): Promise<Record<string, unknown>> {
  const answers: Record<string, unknown> = {};
  for (const [name, script] of Object.entries(ANSWERS)) answers[name] = await decisionsFor(script);
  const unparsed: Record<string, unknown> = {};
  for (const event of UNPARSED_ON_BASE) unparsed[event] = await unparsedEventDecision(event);
  return { answers, unparsed, definitions: definitionDecisions() };
}

describe("HP-28/HP-25 base comparison (recorded on feeaef7cc)", () => {
  it("reproduces every base hook decision and definition reading", async () => {
    const current = await record();
    if (process.env.AMC_RECORD_HOOKS_BASELINE === "1") {
      mkdirSync(resolve("tests/fixtures/hooks"), { recursive: true });
      writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
    }
    const base = JSON.parse(readFileSync(BASELINE, "utf8")) as Record<string, Record<string, unknown>>;
    expect(current.answers).toEqual(base.answers);
    expect(current.definitions).toEqual(base.definitions);
    expect(current.unparsed).toEqual(base.unparsed);
  }, 60_000);
});
