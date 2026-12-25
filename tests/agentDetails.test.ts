/** Another name for an agent, and how long its notes last: what an owner may save, what AMC refuses, and that old records stay. */
import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { handleAgentDetailsRoute } from "../src/api/agentDetailsRouter.js";
import type { ApiRouteContext } from "../src/api/index.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { noteDays, type AgentDetails } from "../src/fleet/agentDetails.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { buildAgentConfig, loadAgentConfig, scaffoldAgent, verifyAgentConfigSignature } from "../src/fleet/registry.js";
import { listReasoningMemoryItems } from "../src/learning/reasoningMemory.js";
import { openLedger } from "../src/ledger/ledger.js";
import type { LocalOwner } from "../src/studio/localOwner.js";
import { isOwnerPath } from "../src/studio/nativeAdmission.js";
import { initWorkspace } from "../src/workspace.js";
import { asPerson, cleanupMemoryFixtures, memoryWorkspace, writeLesson } from "./helpers/reasoningMemoryFixture.js";
import { callRoute } from "./helpers/routeCall.js";

let workspace: string, writable: boolean;
const owner: LocalOwner = { userId: "u-asha", username: "asha", confirm: async () => undefined };
const agent = (agentId: string, agentName: string) => scaffoldAgent(workspace, buildAgentConfig({ agentId, agentName, role: "assistant", domain: "general", primaryTasks: ["support"], stakeholders: ["owner"], riskTier: "med",
  templateId: "openai", baseUrl: "https://api.openai.com", routePrefix: "/openai", auth: { type: "none" } }));
beforeEach(() => { workspace = memoryWorkspace(); writable = true; asPerson(); vi.stubEnv("AMC_VAULT_PASSPHRASE", "agent-details-fixture"); initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" }); agent("reader", "Reader"); agent("critic", "Der Prüfer"); });
afterEach(cleanupMemoryFixtures);

async function send(method: string, id = "reader", body?: unknown, who: LocalOwner | null = owner) {
  const context = { workspace, nativeTasks: { ...(who ? { owner: who } : {}), executionAllowed: () => writable } as NativeTaskApiContext, revalidateAuthority: () => true } as ApiRouteContext;
  const { status, json } = await callRoute((pathname, verb, req, res) => handleAgentDetailsRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/agents/${id}/details`, body);
  return { status, data: json?.data as AgentDetails, error: json?.error as string | undefined };
}
const save = async (more: Partial<AgentDetails>, id = "reader") => send("POST", id, { ...(await send("GET", id)).data, ...more });
const rows = () => {
  const ledger = openLedger(workspace, { readonly: true });
  try { return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit' ORDER BY rowid").pluck().all() as string[]).map(row => JSON.parse(row) as Record<string, unknown>).filter(row => String(row.auditType).startsWith("AGENT_DETAILS_")); }
  finally { ledger.close(); }
};
const DAY = 86_400_000;
const lasts = (item: { createdAt: string; expiresAt: string; reviewAfter: string }) => [item.expiresAt, item.reviewAfter].map(day => Math.round((Date.parse(day) - Date.parse(item.createdAt)) / DAY));

describe("an agent", () => {
  test("gets another name; the inner name stays and the file is signed again", async () => {
    expect((await send("GET")).data).toEqual({ name: "Reader", endDays: 90, reviewDays: 30, seen: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await save({ name: "  Anna 👩‍🔬 " })).toMatchObject({ status: 200, data: { name: "Anna 👩‍🔬", endDays: 90 } });
    expect(loadAgentConfig(workspace, "reader")).toMatchObject({ id: "reader", agentName: "Anna 👩‍🔬", role: "assistant" });
    expect(verifyAgentConfigSignature(workspace, "reader").valid).toBe(true);
    expect(rows()).toMatchObject([{ auditType: "AGENT_DETAILS_CHANGED", username: "asha", before: { name: "Reader" }, after: { name: "Anna 👩‍🔬" } }]);
  });

  test("keeps its name when the new one is empty, long, hidden or taken", async () => {
    for (const [name, words] of [["  ", "Write a name first."], ["a".repeat(61), "A name has 60 letters at most."], ["An\u202ena", "This name holds signs that nobody can see."], ["An\u200bna", "This name holds signs that nobody can see."],
      ["An\nna", "This name holds signs"], ["…", "This name holds signs"], ["der  prüfer", "Another agent has this name. People could mix them up."], ["CRITIC", "Another agent has this name."], ["default", "Another agent has this name."]] as const)
      expect((await save({ name })).error, JSON.stringify(name)).toContain(words);
    expect([loadAgentConfig(workspace, "reader").agentName, rows()]).toEqual(["Reader", []]);
  });

  test("says how long its new notes last; an old note keeps its own days", async () => {
    const old = writeLesson(workspace, "run-1", "An old lesson about the first run.");
    expect(lasts(old)).toEqual([90, 30]);
    for (const [endDays, reviewDays, words] of [[10, 10, "The day to look again must come before the end."], [10, 0, "Give whole days, from 1 to 3650."], [4000, 5, "Give whole days"], [2.5, 1, "Give whole days"]] as const)
      expect((await save({ endDays, reviewDays }, "default")).error).toContain(words);
    expect((await save({ endDays: 10, reviewDays: 4 }, "default")).status).toBe(200);
    expect(lasts(writeLesson(workspace, "run-2", "A new lesson about the second run."))).toEqual([10, 4]);
    expect(lasts(listReasoningMemoryItems({ workspace, agentId: "default" }).find(item => item.memoryId === old.memoryId)!)).toEqual([90, 30]);
    // A file that somebody changed without a signature says nothing about the days, and AMC does not sign it by the way.
    appendFileSync(getAgentPaths(workspace, "default").agentConfig, "\n# more\n");
    expect(noteDays(workspace, "default")).toEqual({ end: 90, review: 30 });
    expect(await send("GET", "default")).toMatchObject({ status: 409, error: expect.stringContaining("signature") });
  });

  test("changes only for the owner who signed in and saw the last version", async () => {
    const { data } = await send("GET");
    expect((await send("GET", "reader", undefined, null)).status).toBe(403);
    expect((await send("POST", "reader", { ...data, name: "Anna" }, null)).status).toBe(403);
    await save({ name: "Berta" });
    expect(await send("POST", "reader", { ...data, name: "Anna" })).toMatchObject({ status: 409, error: "It changed while you were reading. Open it again." });
    expect((await send("GET", "nobody")).status).toBe(404);
    expect((await send("GET", "%2e%2e")).status).toBe(400);
    writable = false;
    expect(await save({ name: "Clara" })).toMatchObject({ status: 403, error: expect.stringContaining("Nothing was saved.") });
    expect(loadAgentConfig(workspace, "reader").agentName).toBe("Berta");
    expect(["/api/v1/agents/reader/details", "/api/v1/agents/reader/day", "/api/v1/agents/a/b/details"].map(isOwnerPath)).toEqual([true, false, false]);
  });
});
