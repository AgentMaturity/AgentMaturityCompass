import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { createForeignRunner } from "../src/agent/foreignSubagentRunner.js";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";
import type { SubagentRunContext } from "../src/agent/subagentSpawn.js";
import type { AgentRules } from "../src/governor/agentRules.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { openLedger } from "../src/ledger/ledger.js";
import { agentRulesGuard } from "../src/tools/guards/managedFloorGuard.js";
import { RUN_CODE_TOOL } from "../src/tools/toolPipeline.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import type { ActionClass } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";

/** How far an agent with rules of its own can reach: one folder, and no program that AMC cannot hold to them. */
let dir: string;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-agent-reach-")));
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated", startingRules: true });
  for (const folder of ["letters/may", "letters-old", "plans"]) mkdirSync(join(dir, folder), { recursive: true });
  for (const file of ["letters/a.txt", "letters-old/a.txt", "plans/secret.txt"]) writeFileSync(join(dir, file), file);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const save = (wish: Partial<Pick<AgentRules, "actions" | "dailyLimits" | "folder">>, expected: string | null = null): Promise<string> =>
  saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, wish: { agentId: "default", actions: {}, dailyLimits: {}, folder: null, ...wish }, expected });
const guard = (name: string, args: Record<string, unknown> = {}, actionClass: ActionClass = "READ_ONLY"): unknown =>
  agentRulesGuard({ workspace: dir, agentId: "default", name, actionClass, arguments: args, requestedMode: "EXECUTE", effectiveMode: "EXECUTE" } as unknown as ToolExecution);
const ONLY = "This agent may only use files in the folder letters.";

describe("a folder", () => {
  it("lets the tools for files work inside it, by whatever name the path has", async () => {
    await save({ folder: "letters" });
    for (const path of ["letters", "./letters", "letters/", "letters/a.txt", "./letters/may/new.txt", "plans/../letters/a.txt", join(dir, "letters", "a.txt")]) {
      for (const tool of ["fs.read", "fs.write", "fs.edit", "ls", "glob", "grep"]) expect(guard(tool, { path }), `${tool} ${path}`).toBeUndefined();
    }
  });

  it("keeps them out of everything else", async () => {
    symlinkSync(join(dir, "plans", "secret.txt"), join(dir, "letters", "link.txt"));
    symlinkSync(join(dir, "plans"), join(dir, "letters", "linked"));
    await save({ folder: "letters" });
    for (const path of ["plans/secret.txt", "letters-old/a.txt", ".", "./", "/", "letters/../plans/secret.txt", "../outside.txt", "~/letters/a.txt", join(dir, "plans", "secret.txt"), "letters/link.txt",
      "letters/linked/secret.txt", "letters/linked/new.txt", ["letters/a.txt", "plans/secret.txt"]]) {
      for (const tool of ["fs.read", "fs.write", "fs.edit", "ls", "glob", "grep"]) expect(guard(tool, { path }), `${tool} ${JSON.stringify(path)}`).toBe(ONLY);
    }
    expect(guard("glob", { path: "letters", file_path: "plans" }), "a second name for another place").toBe(ONLY);
  });

  it("asks for a path, because without one a search starts at the top of the workspace", async () => {
    await save({ folder: "letters" });
    for (const args of [{}, { pattern: "**" }, { pattern: "**", file_path: "letters" }, { path: "" }, { path: null }, { path: 7 }, { path: { toString: "letters" } }]) {
      for (const tool of ["glob", "grep", "ls", "fs.read"]) expect(guard(tool, args), `${tool} ${JSON.stringify(args)}`).toBe(`${ONLY} Name a path in it.`);
    }
  });

  it("holds each file of a patch, also the place a file moves to", async () => {
    await save({ folder: "letters" });
    const patch = (...lines: string[]): Record<string, unknown> => ({ patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });
    expect(guard("apply_patch", patch("*** Add File: letters/new.txt", "+hello"), "WRITE_LOW")).toBeUndefined();
    expect(guard("apply_patch", patch("*** Add File: letters/new.txt", "+hello", "*** Delete File: plans/secret.txt"), "WRITE_LOW")).toBe(ONLY);
    expect(guard("apply_patch", patch("*** Update File: letters/a.txt", "*** Move to: plans/a.txt", "@@", "-letters/a.txt", "+moved"), "WRITE_LOW")).toBe(ONLY);
    expect(guard("apply_patch", { patch: "not a patch", path: "letters/a.txt" }, "WRITE_LOW")).toBe(`${ONLY} Name a path in it.`);
  });

  it("does not take the characters of its name for a pattern", async () => {
    for (const folder of ["draft*", "draft-1"]) mkdirSync(join(dir, folder));
    await save({ folder: "draft*" });
    expect(guard("fs.read", { path: "draft*/a.txt" })).toBeUndefined();
    expect(guard("fs.read", { path: "draft-1/a.txt" })).toBe("This agent may only use files in the folder draft*.");
  });

  it("stops working when a link takes its place, also a link to another folder of the workspace", async () => {
    await save({ folder: "letters" });
    renameSync(join(dir, "letters"), join(dir, "moved"));
    symlinkSync(join(dir, "plans"), join(dir, "letters"));
    expect(guard("fs.read", { path: "letters/secret.txt" })).toBe(`${ONLY} Something else is in its place now, so an owner has to look at it.`);
  });

  it("lets no other tool run but those that open no file, and a tool nobody looked at does not run", async () => {
    const names = [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map((tool) => tool.name);
    const all = [...names, RUN_CODE_TOOL, "http.fetch", "git.status", "git.commit", "git.push", "process.spawn", "mcp.files.read", "a.new.tool"];
    expect(all.filter((name) => guard(name, { path: "letters/a.txt", patch: "" }) === undefined), "without a list").toEqual(all);
    await save({ folder: "letters" });
    const run = all.filter((name) => guard(name, { path: "letters/a.txt", patch: "*** Begin Patch\n*** Add File: letters/b.txt\n+b\n*** End Patch" }) === undefined);
    expect(run).toEqual(["fs.read", "fs.write", "fs.edit", "apply_patch", "ls", "glob", "grep", "tool_search", "amc_look", "web_fetch", "web_search", "ask_user", "todo", "plan", "plan_exit", "get_goal", "http.fetch"]);
    expect(guard("memory_search", { query: "secret" })).toBe(`${ONLY} AMC cannot hold memory_search to it.`);
  });
});

describe("a program that AMC cannot hold to the rules of the agent", () => {
  const LISTS: readonly (readonly [string, Partial<Pick<AgentRules, "actions" | "dailyLimits" | "folder">>])[] = [
    ["a kind that never runs", { actions: { DEPLOY: "NEVER" } }], ["a kind that asks first", { actions: { READ_ONLY: "ASK_FIRST" } }],
    ["a number a day", { dailyLimits: { WRITE_LOW: 3 } }], ["a folder", { folder: "letters" }]];

  it.each(LISTS)("does not start for an agent with %s", async (_what, wish) => {
    await save(wish);
    for (const tool of [RUN_CODE_TOOL, "acp_delegate"]) expect(guard(tool)).toBe(`This agent has rules of its own, and AMC cannot hold the program that ${tool} starts to them.`);
  });

  it("does not start in a chat that works with programs either", async () => {
    const ledger = openLedger(dir);
    try { ledger.startSession({ sessionId: "reach", runtime: "amc", binaryPath: "test", binarySha256: "test" }); } finally { ledger.close(); }
    const run = async (): Promise<{ outcome: string; content: string }> => {
      const { seam } = agentToolset({ workspace: dir, agentId: "default", sessionId: "reach", mode: "code" });
      const { outcome, content } = await seam.execute({ callId: randomUUID(), toolName: RUN_CODE_TOOL, rawArguments: JSON.stringify({ source: "return 40 + 2;" }), sessionId: "reach", turn: 1, step: 1,
        parentToken: null, dispatch: "native", signal: new AbortController().signal });
      return { outcome, content: String(content) };
    };
    const refusal = "This agent has rules of its own, and AMC cannot hold the program that run_code starts to them.";
    expect((await run()).content, "42, or no safe place for programs on this computer").not.toContain("rules of its own");
    await save({ actions: { DEPLOY: "NEVER" } });
    expect(await run()).toEqual({ outcome: "DENIED", content: expect.stringContaining(refusal) });
  });

  it("starts again once an owner took everything out", async () => {
    const digest = await save({ folder: "letters" });
    await save({}, digest);
    for (const tool of [RUN_CODE_TOOL, "acp_delegate"]) expect(guard(tool)).toBeUndefined();
  });

  it("is not started as a helper of the agent either, and gets no pass", async () => {
    const passes: string[] = [];
    const run = createForeignRunner({ workspace: dir, spawn: () => ({ command: "true", args: [] }), governedEnv: () => { passes.push("asked"); return { env: {}, lease: "" }; } });
    const goal = { goal: "write a letter", childSessionId: "child", toolsetAgentId: "default" } as unknown as SubagentRunContext;
    expect((await run(goal)).reason, "without a list the next check answers").toContain("no lease was issued");
    await save({ actions: { WRITE_LOW: "NEVER" } });
    expect(await run(goal)).toEqual({ ok: false, text: "", reason: "This agent has rules of its own, and AMC cannot hold another program to them." });
    expect(passes, "only the first time").toEqual(["asked"]);
  });
});
