import { join } from "node:path";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import {
  governanceFixture,
  cleanupGovernanceFixtures,
  loginAs,
  decideBound,
  AGENT,
  OWNER,
  AUDITOR,
} from "./governor/governanceFixture.js";
import { requestReviewRecord, fileReviewRecord } from "../src/approvals/reviewRecords.js";
import { buildPromptPackForApi } from "../src/prompt/promptPackApi.js";
import {
  requestPromptStageReview,
  filePromptStageReview,
  applyPromptStage,
  pinPromptStage,
  preparePromptStage,
  promptStageHistory,
  type StageInput,
} from "../src/prompt/promptStages.js";
import { registerPromptStageCommands } from "../src/prompt/promptStageCommands.js";
import { buildAgentConfig, scaffoldAgent } from "../src/fleet/registry.js";
import { Playground } from "../src/agents/playground.js";

afterEach(cleanupGovernanceFixtures);
describe("reviewed immutable prompt stages", () => {
  it("requires a scoped pack and approval, pins during execution, accepts a reviewed rollback and refuses stale or modified content", async () => {
    const { workspace } = governanceFixture();
    scaffoldAgent(
      workspace,
      buildAgentConfig({
        agentId: AGENT,
        agentName: "Support",
        role: "assistant",
        domain: "support",
        primaryTasks: ["support"],
        stakeholders: ["owner"],
        riskTier: "med",
        templateId: "openai",
        baseUrl: "http://127.0.0.1",
        routePrefix: "/openai",
        auth: { type: "bearer_env", env: "AMC_TEST_PROVIDER" },
      })
    );
    const operator = loginAs(workspace, "stage-operator", ["OPERATOR"]),
      reviewer = loginAs(workspace, "stage-reviewer", ["AUDITOR"]);
    const command = new Command();
    registerPromptStageCommands(command);
    expect(command.commands[0]?.commands.map((c) => c.name())).toEqual([
      "preview",
      "prepare",
      "apply",
      "history",
      "pin",
      "request-review",
      "file-review",
    ]);
    const first = buildPromptPackForApi({ workspace, agentId: AGENT });
    const second = buildPromptPackForApi({ workspace, agentId: AGENT });
    const base = { agent: AGENT, stage: "canary" };
    const genesis: StageInput = { ...base, expected: null, candidate: first.persisted.snapshotPath };
    const review = async (
      input: StageInput,
      decision: "approved" | "rejected" = "approved",
      requesterId = operator.userId
    ) => {
      const { subject } = preparePromptStage(workspace, operator.tokenFile, input);
      const { draft, approval } = await requestReviewRecord(workspace, AGENT, {
        subject,
        decision,
        sessionTokenFile: reviewer.tokenFile,
        requesterId,
        findings: [],
        expiresAt: null,
      });
      decideBound(workspace, approval, [OWNER, AUDITOR]);
      await fileReviewRecord(workspace, draft, approval);
    };
    await expect(applyPromptStage(workspace, operator.tokenFile, genesis)).rejects.toThrow("approval");
    await review(genesis, "approved", "somebody-else");
    await expect(applyPromptStage(workspace, operator.tokenFile, genesis)).rejects.toThrow("approval");
    const handoff = await requestPromptStageReview(
      workspace,
      reviewer.tokenFile,
      genesis,
      operator.userId,
      "approved",
      "Verified the pack and scope."
    );
    await expect(filePromptStageReview(workspace, operator.tokenFile, handoff)).rejects.toThrow("handoff");
    decideBound(workspace, handoff.approval, [OWNER, AUDITOR]);
    await filePromptStageReview(workspace, reviewer.tokenFile, handoff);
    const start = await applyPromptStage(workspace, operator.tokenFile, genesis);
    const upgrade: StageInput = { ...base, expected: start.event, candidate: second.persisted.snapshotPath };
    await review(upgrade);
    let moved = false;
    const playground = new Playground(async (prompt) => {
      if (!moved) {
        moved = true;
        await applyPromptStage(workspace, operator.tokenFile, upgrade);
      }
      return { output: prompt.systemPrompt!, latencyMs: 0 };
    });
    const session = playground.createSession("frozen prompt");
    for (const name of ["left", "right"])
      playground.addStagedPrompt(
        session.sessionId,
        { workspace, sessionTokenFile: operator.tokenFile, agent: AGENT, stage: "canary" },
        { name, userPrompt: "Read {{ticket}}", model: "local-fixture" }
      );
    const missing = playground.addTestcase(session.sessionId, { name: "missing", variables: {} })!;
    await expect(playground.runComparison(session.sessionId, missing.id)).rejects.toThrow(
      "Missing staged prompt variable"
    );
    expect(moved).toBe(false);
    const input = playground.addTestcase(session.sessionId, { name: "present", variables: { ticket: "A-9" } })!;
    const result = await playground.runComparison(session.sessionId, input.id);
    expect(result?.variants.map((v) => v.promptStage?.packSha256)).toEqual([first.sha256, first.sha256]);
    const active = pinPromptStage(workspace, operator.tokenFile, AGENT, "canary");
    expect(active.packSha256).toBe(second.sha256);
    await expect(applyPromptStage(workspace, operator.tokenFile, upgrade)).rejects.toThrow("changed");
    const rollback: StageInput = { ...base, expected: active.event, rollbackTo: start.event };
    await expect(applyPromptStage(workspace, operator.tokenFile, rollback)).rejects.toThrow("approval");
    await review(rollback);
    const reverted = await applyPromptStage(workspace, operator.tokenFile, rollback);
    expect(reverted.transition.packSha256).toBe(first.sha256);
    expect(promptStageHistory(workspace, operator.tokenFile, AGENT, "canary")).toHaveLength(3);
    const stageDir = join(workspace, ".amc", "prompt", "stages", AGENT, "canary");
    const lastEvent = join(stageDir, "00002.json"), pendingEvent = join(stageDir, ".pending-event.json");
    // The host accepted the signed event, but the process stopped before renaming its local copy.
    renameSync(lastEvent, pendingEvent);
    expect(pinPromptStage(workspace, operator.tokenFile, AGENT, "canary").event).toBe(reverted.event);
    renameSync(pendingEvent, lastEvent);
    const restored = readFileSync(lastEvent);
    unlinkSync(lastEvent);
    expect(() => pinPromptStage(workspace, operator.tokenFile, AGENT, "canary")).toThrow(/truncated/);
    await expect(applyPromptStage(workspace, operator.tokenFile, rollback)).rejects.toThrow(/truncated/);
    writeFileSync(lastEvent, restored, {mode: 0o600});
    expect(pinPromptStage(workspace, operator.tokenFile, AGENT, "canary").event).toBe(reverted.event);
    const declined: StageInput = {
      ...base,
      stage: "rejected",
      expected: null,
      candidate: second.persisted.snapshotPath,
    };
    await review(declined, "rejected");
    await expect(applyPromptStage(workspace, operator.tokenFile, declined)).rejects.toThrow("approval");
    expect(() => preparePromptStage(workspace, reviewer.tokenFile, genesis)).toThrow("operator");
    writeFileSync(
      join(workspace, ".amc", "prompt", "stages", "objects", first.sha256 + ".amcprompt"),
      "broken"
    );
    expect(() => pinPromptStage(workspace, operator.tokenFile, AGENT, "canary")).toThrow("changed");
  }, 120000);
});
