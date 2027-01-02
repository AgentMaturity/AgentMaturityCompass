/**
 * What a skill closed stays closed for the whole chat: also when the chat was put away and goes on later, and in a new
 * chat that goes on with its words. The skill's text is still in the conversation then, so its limit has to be there too.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACP_ERROR } from "../src/acp/acpErrors.js";
import { AMCNativeRefusedError } from "../src/sdk/nativeAgentErrors.js";
import { closedToolsRow, describeSkillRows, toolsClosedEarlier } from "../src/skills/skillEvidence.js";
import { nativeUpdateStartupRefusal } from "../src/studio/nativeResidency.js";
import { textStep } from "./helpers/agentLoopHarness.js";
import { forkSkillChat, loadStep, skillChat, skillChatWorkspace, writeStep, type SkillChatWorkspace } from "./helpers/skillChat.js";

const UNKNOWN = "AMC cannot tell which tools a skill closed in this chat. Start a new chat.";
const CLOSED = ["fs.write", "acp_delegate", "acp_delegate_permission", "delegate", "workflow", "delegate_continue"];
let made: SkillChatWorkspace, workspace: string;
beforeEach(() => { made = skillChatWorkspace(); ({ workspace } = made); });
afterEach(() => made.remove());

/** The chat goes on: its next request is offered none of the closed tools, and a call of one of them does nothing. */
async function staysClosed(sessionId: string, id: string, model?: string): Promise<void> {
  const { offered, answers } = await skillChat(workspace, [writeStep(id), textStep("Done.")], ["And now?"], { goesOn: sessionId, ...(model && { model }) });
  expect(answers, id).toEqual([expect.objectContaining({ ok: true })]);
  expect(offered.map(names => names.filter(name => CLOSED.includes(name))), id).toEqual(offered.map(() => []));
  expect(offered[0], id).toEqual(expect.arrayContaining(["skill.load", "fs.read"]));
  expect(made.written(id), id).toBe(false);
}
async function isOpen(sessionId: string, id: string, model?: string): Promise<void> {
  const { offered } = await skillChat(workspace, [writeStep(id), textStep("Done.")], ["And now?"], { goesOn: sessionId, ...(model && { model }) });
  expect(offered[0], id).toEqual(expect.arrayContaining(["fs.write", "delegate", "workflow"]));
  expect(made.written(id), id).toBe(true);
}
const byPerson = () => skillChat(workspace, [textStep("Done.")], ["/strict go"]);
const byAi = () => skillChat(workspace, [loadStep("a", "strict"), textStep("Done.")], ["Use the strict skill."]);

describe("a chat that was put away and goes on", () => {
  it("keeps the tools closed, whoever started the skill, each time it goes on", async () => {
    for (const [who, start] of [["person", byPerson], ["ai", byAi]] as const) {
      const { sessionId, answers } = await start();
      expect(answers, who).toEqual([expect.objectContaining({ ok: true })]);
      await staysClosed(sessionId, `${who}-1`);
      await staysClosed(sessionId, `${who}-2`);
    }
  }, 120_000);

  it("has its tools when no skill closed them", async () => {
    await isOpen((await skillChat(workspace, [loadStep("a", "plain"), textStep("Done.")], ["/plain go"])).sessionId, "open");
  }, 60_000);

  it("writes down what a person's start closed before the line that starts it, so a stop between the two loses nothing", async () => {
    const { rows } = await byPerson();
    const row = rows.findIndex(one => one.meta.auditType === "NATIVE_SKILL_PERSON_LOAD"), line = rows.findIndex(one => one.type === "loop/inbox" || one.type === "user/message");
    expect(rows[row]!.meta).toMatchObject({ skill: "strict", closedTools: CLOSED });
    expect(row).toBeLessThan(line);
    expect(describeSkillRows(rows.map(one => ({ event_type: one.type, meta_json: JSON.stringify(one.meta) }))).join("\n")).toContain(`It closed for the rest of the chat: ${CLOSED.join(", ")}.`);
  }, 60_000);

  it("writes nothing down and closes nothing when a skill was not started", async () => {
    const { rows, answers, sessionId } = await skillChat(workspace, [textStep("Done.")], ["/typo go", "Hello."]);
    expect(answers).toEqual([expect.objectContaining({ ok: false }), expect.objectContaining({ ok: true })]);
    expect(rows.filter(row => row.meta.auditType === "NATIVE_SKILL_PERSON_LOAD")).toEqual([]);
    await isOpen(sessionId, "after-typo");
  }, 60_000);

  it("keeps the web restriction even when a new chat takes no messages or skills", async () => {
    const { sessionId } = await skillChat(workspace, [textStep("Done.")], ["Hello."], { prepare: session => {
      const meta = closedToolsRow("web-parent", "web-parent", ["amc:web-only"]);
      session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta });
    } });
    const child = forkSkillChat(workspace, sessionId, { inheritConversation: false });
    await expect(skillChat(workspace, [textStep("Done.")], ["Hello."], { goesOn: child }))
      .rejects.toThrow("This chat has read the web.");
  }, 60_000);

  it("does not go on when a row does not say which tools are closed", async () => {
    const damaged = { auditType: "NATIVE_SKILL_LOAD", decision: "allow", skill: "strict", closedTools: "fs.write" };
    const { sessionId } = await skillChat(workspace, [textStep("Done.")], ["Hello."], { prepare: session => { session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(damaged), meta: damaged }); } });
    await expect(skillChat(workspace, [textStep("Done.")], ["And now?"], { goesOn: sessionId })).rejects.toThrow(UNKNOWN);
    expect(() => forkSkillChat(workspace, sessionId)).toThrow(UNKNOWN);
    expect(() => forkSkillChat(workspace, sessionId, { inheritConversation: false, handoffNote: "Carry on." })).toThrow(UNKNOWN);
    await isOpen(forkSkillChat(workspace, sessionId, { inheritConversation: false }), "fresh");
  }, 120_000);
});

describe("a new chat that goes on from another one", () => {
  it("keeps the tools closed when it takes the words or a note along, and also when it is put away itself", async () => {
    const { sessionId } = await byPerson();
    for (const [how, options] of [["words", {}], ["note", { inheritConversation: false, handoffNote: "Carry on with the strict work." }]] as const) {
      const child = forkSkillChat(workspace, sessionId, options);
      await staysClosed(child, `${how}-1`);
      await staysClosed(child, `${how}-2`);
      await staysClosed(forkSkillChat(workspace, child), `${how}-3`);
    }
  }, 180_000);

  it("carries restrictions to another AI only when the copied words include the skill", async () => {
    const { sessionId } = await skillChat(workspace, Array.from({ length: 4 }, () => textStep("Done.")),
      ["Hello.", "/strict go", "Next.", "Last."]);
    await staysClosed(forkSkillChat(workspace, sessionId, { words: {} }), "whole", "claude-second-test");
    await staysClosed(forkSkillChat(workspace, sessionId, { words: { upTo: 3 } }), "after", "claude-second-test");
    await isOpen(forkSkillChat(workspace, sessionId, { words: { upTo: 1 } }), "before", "claude-second-test");
  }, 180_000);

  it("has the tools closed also when the first chat had none at all", async () => {
    const { sessionId, answers } = await skillChat(workspace, [textStep("Done.")], ["/strict go"], { withoutTools: true });
    expect(answers).toEqual([expect.objectContaining({ ok: true })]);
    await staysClosed(forkSkillChat(workspace, sessionId), "first-without");
  }, 60_000);

  it("has its tools when it takes nothing along, or only words from before the skill", async () => {
    const { sessionId } = await skillChat(workspace, [textStep("Hi."), textStep("Done.")], ["Hello.", "/strict go"]);
    await isOpen(forkSkillChat(workspace, sessionId, { inheritConversation: false }), "alone");
    await isOpen(forkSkillChat(workspace, sessionId, { forkTurn: 1 }), "earlier");
    const first = await byPerson();
    await isOpen(forkSkillChat(workspace, first.sessionId, { forkTurn: 0 }), "from-the-start");
  }, 180_000);
});

describe("the tools closed earlier in a chat", () => {
  it("are asked for by Studio's page too: it says why the chat does not go on", () => {
    const refused = new AMCNativeRefusedError(ACP_ERROR.invalidParams, "verified session resume was refused", { reason: "SKILL_TOOLS_UNKNOWN" });
    expect(nativeUpdateStartupRefusal(refused)).toMatchObject({ code: "NATIVE_SKILL_TOOLS_UNKNOWN", statusCode: 409, message: UNKNOWN });
  });

  const audit = (meta: unknown) => ({ event_type: "audit", meta_json: typeof meta === "string" ? meta : JSON.stringify(meta) });

  it("are those of every start, once each; an old row and a refused start close nothing", () => {
    expect(toolsClosedEarlier([audit({ auditType: "NATIVE_SKILL_LOAD", decision: "allow", closedTools: ["fs.write", "delegate"] }), audit({ auditType: "NATIVE_SKILL_LOAD", decision: "deny", closedTools: ["glob"] }),
      audit({ auditType: "NATIVE_SKILL_PERSON_LOAD", closedTools: ["bash", "delegate"] }), audit({ auditType: "NATIVE_SKILL_TOOLS_CLOSED", closedTools: ["grep"] }),
      audit({ auditType: "NATIVE_SKILL_PERSON_LOAD", skill: "from-before" }), audit({ auditType: "SOMETHING_ELSE", closedTools: ["ls"] }), { event_type: "stdout", meta_json: null }])).toEqual(["fs.write", "delegate", "bash", "grep"]);
  });

  it("are unknown, not none, when a row cannot be read", () => {
    for (const row of ['{"auditType":"NATIVE_SKILL_LOAD","decision":"allow",', { auditType: "NATIVE_SKILL_PERSON_LOAD", closedTools: "bash" }, { auditType: "NATIVE_SKILL_PERSON_LOAD", closedTools: [7] },
      { auditType: "NATIVE_SKILL_LOAD", decision: "allow", closedTools: null }, { auditType: "NATIVE_SKILL_TOOLS_CLOSED" }]) {
      expect(() => toolsClosedEarlier([audit(row)]), JSON.stringify(row)).toThrow(UNKNOWN);
    }
  });
});
