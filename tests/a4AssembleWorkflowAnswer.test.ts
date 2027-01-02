import { describe, expect, it } from "vitest";
import { eligibleStudioTools, studioToolAvailable } from "../src/agent/nativeToolSelection.js";
import { answerGaps, parseProvider, workflowPlanOf } from "../src/a4/spec/assemble.js";

/**
 * A4 Assemble reads two free-text answers as data before anything could run: the provider (`stub` or `provider:model`)
 * and the declared workflow (JSON, capped at 64 nodes before any recursion, delegating only under act_with_approval).
 */
const agent = (id: string) => ({ kind: "agent", id, runAs: "researcher", goal: "g" });

it("keeps an invalid native tool selection from becoming the full workspace scope", () => {
  const answer = (questionId: string, value: unknown) =>
    ({ questionId, value, source: "user" as const, answeredAtRevision: 1, dependencyDigest: "0".repeat(64) });
  const common = [answer("path", "native"), answer("autonomy", "act_with_approval")];
  for (const tools of [null, {}, false, "  ", [], [null], ["fs.read", 2], ["fs.read", ""], ["fs.read", "fs.read"], ["*"], ["fs.read,fs.write"], ["fs.read", "job_start"], ["acp_delegate_permission"]]) {
    expect(answerGaps([...common, answer("tools", tools)], new Map()).invalid, JSON.stringify(tools)).toContain("tools");
  }
  for (const tools of [["fs.read"], "fs.read\nglob", ["job_start", "bash"], ["acp_delegate"], ["acp_delegate_permission", "acp_delegate"]]) {
    expect(answerGaps([...common, answer("tools", tools)], new Map()).invalid).not.toContain("tools");
  }
  expect(answerGaps(common, new Map()).invalid).not.toContain("tools"); // omitted by legacy callers
});

it("does not offer a command or background job without its required shell", () => {
  expect(studioToolAvailable("fs.read", "refused")).toBe(true);
  for (const tool of ["bash", "job_start", "terminal_open"]) expect(studioToolAvailable(tool, "refused")).toBe(false);
  expect(studioToolAvailable("job_start", "unconfined-opt-in")).toBe(false);
  expect(studioToolAvailable("bash", "confined")).toBe(true);
  expect(studioToolAvailable("bash", "unconfined-opt-in")).toBe(true);
  const jobs = [{ name: "job_start" }, { name: "acp_delegate_permission" }];
  expect(eligibleStudioTools(jobs, "confined")).toEqual([]);
  const complete = [...jobs, { name: "bash" }, { name: "acp_delegate" }];
  expect(eligibleStudioTools(complete, "confined")).toEqual(complete);
});

describe("parseProvider", () => {
  it("reads stub alone and a model-requiring provider with its model", () => {
    expect(parseProvider("stub")).toEqual({ provider: "stub", model: null });
    expect(parseProvider(" anthropic : claude-x ")).toEqual({ provider: "anthropic", model: "claude-x" });
  });

  it("refuses an unknown provider, a stub with a model, a provider without one, and an unreadable model", () => {
    for (const value of ["nope:model", "stub:model", "openai", "openai:", `openai:${"m".repeat(201)}`, "openai:bad\u0007name", null, 7]) {
      expect(parseProvider(value), String(value)).toBeNull();
    }
  });
});

describe("workflowPlanOf", () => {
  it("is null when no workflow is declared", () => {
    for (const value of [null, undefined, "", "   "]) expect(workflowPlanOf(value, "act_with_approval")).toBeNull();
  });

  it("reads a plan given as JSON text or as an object, and counts its agents", () => {
    const plan = { kind: "parallel", id: "p", children: [agent("a"), agent("b")] };
    expect(workflowPlanOf(JSON.stringify(plan), "act_with_approval")).toMatchObject({ agents: 2, plan: { kind: "parallel", id: "p" } });
    expect(workflowPlanOf(plan, "act_with_approval")).toMatchObject({ agents: 2 });
  });

  it("refuses text that is not JSON, an invalid plan, and a plan without act_with_approval", () => {
    expect(workflowPlanOf("{not json", "act_with_approval")).toEqual({ error: "the workflow is not JSON" });
    expect(workflowPlanOf({ kind: "parallel", id: "q", children: [agent("a"), agent("a")] }, "act_with_approval")).toHaveProperty("error");
    expect(workflowPlanOf(agent("a"), "suggest_only")).toEqual({ error: "a workflow delegates with the signed workspace tools: choose autonomy act_with_approval" });
  });

  it("refuses more than 64 nodes, wide or deep, before parsing them", () => {
    const cap = { error: "a workflow plan may contain at most 64 nodes" };
    expect(workflowPlanOf({ kind: "parallel", id: "w", children: Array.from({ length: 65 }, (_, index) => agent(`a${index}`)) }, "act_with_approval")).toEqual(cap);
    let deep: Record<string, unknown> = agent("leaf");
    for (let index = 0; index < 70; index += 1) deep = { kind: "sequence", id: `s${index}`, stages: [deep] };
    expect(workflowPlanOf(deep, "act_with_approval")).toEqual(cap);
    expect(workflowPlanOf({ kind: "parallel", id: "x", children: [1, null, [agent("z")]] }, "act_with_approval")).toHaveProperty("error");
  });
});
