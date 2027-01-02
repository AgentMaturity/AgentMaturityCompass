import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES, toolsClosedWith } from "../src/agent/nativeToolCapabilities.js";
import { composeNativeBackground } from "../src/agent/nativeBackground.js";
import { skillLoadTool } from "../src/skills/skillLoadTool.js";
import { applySkillToolRestriction, workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { defineTool, ToolRegistry } from "../src/tools/toolRegistry.js";
import { textStep } from "./helpers/agentLoopHarness.js";
import { loadStep as load, skillChat, skillChatWorkspace, writeStep as write, type SkillChatWorkspace } from "./helpers/skillChat.js";

/** `disallowed-tools` holds for both ways in: a person's `/name`, and the AI's own `skill.load`. */
let made: SkillChatWorkspace, workspace: string;
beforeEach(() => { made = skillChatWorkspace(); ({ workspace } = made); });
afterEach(() => made.remove());
const written = (id: string): boolean => made.written(id);
const chat = (steps: Parameters<typeof skillChat>[1], prompts: readonly string[]) => skillChat(workspace, steps, prompts);

describe("a skill that closes tools, started by the AI itself", () => {
  it("closes them for the rest of the chat, and helpers with them", async () => {
    const { offered, answers, receipts } = await chat([load("a", "strict"), write("late"), textStep("Done."), load("b", "strict"), load("c", "strict", "references/more.md"), textStep("Again."), textStep("Once more.")],
      ["Use the strict skill.", "And again.", "/strict once more"]);
    expect(answers).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
    expect(offered[0]).toEqual(expect.arrayContaining(["skill.load", "fs.read", "fs.write", "delegate", "workflow"]));
    for (const later of offered.slice(1)) {
      expect(later).toEqual(expect.arrayContaining(["skill.load", "fs.read"]));
      expect(later.filter(name => ["fs.write", "delegate", "workflow"].includes(name))).toEqual([]);
    }
    expect(written("late")).toBe(false);
    const closedTools = ["fs.write", "acp_delegate", "acp_delegate_permission", "delegate", "workflow", "delegate_continue"];
    expect(receipts.map(({ decision, skill, file, closedTools }) => ({ decision, skill, file, closedTools }))).toEqual([
      { decision: "allow", skill: "strict", file: undefined, closedTools }, { decision: "allow", skill: "strict", file: undefined, closedTools },
      { decision: "allow", skill: "strict", file: "references/more.md", closedTools }
    ]);
  }, 60_000);

  it("closes them with the first text of the skill, also when that is another of its files", async () => {
    const { offered } = await chat([load("a", "strict", "references/more.md"), textStep("Done.")], ["Look at the strict skill."]);
    expect(offered[0]).toContain("fs.write");
    expect(offered[1]).not.toContain("fs.write");
  }, 60_000);

  it("is not started when it closes a tool that AMC does not know, and nothing is handed over or closed", async () => {
    const { offered, receipts } = await chat([load("a", "typo"), write("still"), textStep("Done.")], ["Use the typo skill."]);
    expect(offered[1]).toEqual(offered[0]);
    expect(written("still")).toBe(true);
    expect(receipts).toEqual([expect.objectContaining({ decision: "deny", reason: expect.stringMatching(/^skill\.load refused: This skill closes tools, and AMC cannot close them here: .*not registered for this run: Wirte/) })]);
    expect(JSON.stringify(receipts)).not.toContain("closedTools");
  }, 60_000);

  it("closes the tools of AMC for a name of Claude Code, and starts when this chat does not have the tool at all", async () => {
    const { offered, receipts } = await chat([load("a", "absent"), load("b", "fromclaude"), write("late"), textStep("Done.")], ["Use both."]);
    expect(offered[0]).toEqual(expect.arrayContaining(["fs.write", "apply_patch"]));
    expect(offered[0]).not.toContain("plan_exit");
    expect(offered[2]).not.toEqual(expect.arrayContaining(["fs.write"]));
    expect(offered[2]).not.toEqual(expect.arrayContaining(["apply_patch"]));
    expect(written("late")).toBe(false);
    expect(receipts.slice(0, 2)).toEqual([expect.objectContaining({ decision: "allow", skill: "absent", closedTools: expect.arrayContaining(["plan_exit"]) }),
      expect.objectContaining({ decision: "allow", skill: "fromclaude", closedTools: expect.arrayContaining(["fs.write", "apply_patch"]) })]);
  }, 60_000);

  it("changes nothing when the skill closes no tool", async () => {
    const { offered, receipts } = await chat([load("a", "plain"), write("free"), textStep("Done.")], ["Use the plain skill."]);
    expect(offered[1]).toEqual(offered[0]);
    expect(written("free")).toBe(true);
    expect(receipts).toEqual([expect.objectContaining({ decision: "allow", skill: "plain" })]);
    expect(receipts[0]).not.toHaveProperty("closedTools");
  }, 60_000);

  it("is refused where nobody can close its tools, and says who can start it", async () => {
    const tool = skillLoadTool({ roots: workspaceSkillRoots(workspace), record: () => undefined });
    for (const file of [undefined, "references/more.md"]) {
      await expect(tool.body({ name: "skill.load", arguments: { name: "strict", ...(file === undefined ? {} : { file }) }, effectiveMode: "EXECUTE" } as never))
        .rejects.toThrow("This skill closes tools, and AMC cannot close them here. A person can start it with /strict.");
    }
  });
});

describe("what is closed along with a tool", () => {
  const HANDS_ON = ["acp_delegate", "acp_delegate_permission", "delegate", "workflow", "delegate_continue"], SHELLS = ["terminal_open", "terminal_send"];

  it("is every way to hand the work to somebody else, and with the shell a terminal too, however the skill is started", async () => {
    for (const [steps, prompt] of [[[load("a", "noshell"), textStep("Done.")], "Use the noshell skill."], [[textStep("Done.")], "/noshell go"]] as const) {
      const { offered, visible, answers } = await chat([...steps], [prompt]);
      expect(answers, prompt).toEqual([expect.objectContaining({ ok: true })]);
      if (offered.length > 1) expect(offered[0]).toEqual(expect.arrayContaining(["acp_delegate", "delegate", "workflow", ...SHELLS]));
      expect(offered.at(-1)!.filter(name => ["bash", ...HANDS_ON, ...SHELLS].includes(name)), prompt).toEqual([]);
      expect(visible.filter(name => ["bash", ...HANDS_ON, ...SHELLS].includes(name)), prompt).toEqual([]);
      expect(offered.at(-1)).toEqual(expect.arrayContaining(["fs.read", "fs.write"]));
    }
  }, 60_000);

  it("leaves a terminal open where the shell is open, and closes nothing for a skill without the field", () => {
    expect(toolsClosedWith(["fs.write"])).toEqual(["fs.write", ...HANDS_ON]);
    expect(toolsClosedWith(["bash"])).toEqual(["bash", ...HANDS_ON, ...SHELLS]);
    expect(toolsClosedWith([])).toEqual([]);
  });

  it("covers every tool whose name says that it hands work on, so that a new one is not forgotten", () => {
    const named = [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].filter(tool => /delegate|workflow/.test(tool.name));
    expect(named.map(tool => tool.name)).toEqual(HANDS_ON);
    expect(named.filter(tool => tool.handsWorkOn !== true)).toEqual([]);
  });

  it("covers a background job, whose command goes through the closed shell", async () => {
    const registry = new ToolRegistry(), ran: string[] = [];
    const pipeline = new ToolPipeline({ registry, workspace, authorizeClasses: new Set() }); // the signed policy is not the question here
    registry.define(defineTool({ name: "bash", actionClass: "WRITE_HIGH", description: "Run a command.",
      body: execution => { ran.push(String(execution.arguments.command)); return { ok: true, output: "done", effect: "applied" }; } }));
    const background = composeNativeBackground({ workspace, sessionId: () => "s", pipeline: () => pipeline, confinedShell: () => true });
    for (const tool of background.tools) registry.define(tool);
    const call = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "default", arguments: args, requestedMode: "EXECUTE", ownerStep: { sessionId: "s", turn: 1, step: 1, callId: name } });
    const job = async (command: string): Promise<string> => {
      const { id } = JSON.parse((await call("job_start", { command })).output) as { id: string };
      return (await call("job_output", { job_id: id, cursor: 0, wait: true, timeout_ms: 5_000 })).output;
    };
    try {
      await job("first");
      expect(ran).toEqual(["first"]);
      expect(applySkillToolRestriction(registry, { ok: true, prompt: "", contextPlugins: [], disallowedTools: ["bash"] }, "default")).toBeUndefined();
      const refused = await job("second");
      expect(ran, refused).toEqual(["first"]);
    } finally { await background.shutdown(); }
  }, 30_000);
});
