import * as setupPlans from "../src/a4/planTools.js";
import * as search from "../src/tools/webSearchService.js";
import * as rules from "../src/governor/yesOutcomes.js";
import { webOptions } from "../src/studio/nativeWeb.js";
import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as plan from "../src/catalog/compiler/activate.js";
import { initWorkspace } from "../src/workspace.js";
import { actionPolicyPath, initActionPolicy } from "../src/governor/actionPolicyStore.js";
import { nativeTaskStartSchema } from "../src/studio/nativeTaskInput.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import { assertNativeExecutionIdentity } from "../src/studio/nativeAdmission.js";
import { acpRouteFor } from "../src/acp/acpStdioMain.js";
import { keepToolsClosed } from "../src/agent/toolSeam.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const start = { provider: "anthropic", tools: "web", prompt: "Look up the weather.", agentId: "default",
  model: "fixture", clientRequestId: randomUUID() } as const;
test("web is a separate level without grants, checks, a worker or a terminal shortcut", () => {
  expect(nativeTaskStartSchema.safeParse(start).success).toBe(true);
  for (const extra of [{ toolsDigest: "a".repeat(64) }, { toolNames: ["fs.read"] }, { detached: true }, { validation: {} }])
    expect(nativeTaskStartSchema.safeParse({ ...start, ...extra }).success).toBe(false);
  expect(() => assertNativeExecutionIdentity({ ...start, actor: { isAdmin: false, userId: "first", nativeCsrfToken: null, thisComputer: true } })).toThrow();
  expect(acpRouteFor({ ...start, providerId: start.provider, workspace: ".", systemPrompt: "Answer" })).toHaveProperty("error");
  expect(() => keepToolsClosed({ withhold: vi.fn() } as unknown as Parameters<typeof keepToolsClosed>[0], ["amc:web-only"])).toThrow("Open a new chat");
});

test("options and service enforce account, company, and current house rules", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "web-rules-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("ANTHROPIC_API_KEY", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", actionPolicy: false });
  const service = createNativeTaskService({ workspace });
  const actor = { principalId: "session:LOCAL_USER:owner", agentId: "default", demo: false };
  try {
    const options = await service.configuration(actor);
    expect(options.providers.find(p => p.id === "anthropic")?.web).toMatchObject({ available: true, cost: expect.stringContaining("one cent") });
    expect(options.providers.find(p => p.id === "gemini")?.web?.message).toContain("Google");
    await expect(service.start({ ...actor, thisComputer: true }, start)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.start(actor, { ...start, provider: "gemini" })).rejects.toMatchObject({ code: "NATIVE_WEB_UNAVAILABLE" });
    const active = vi.spyOn(plan, "loadActiveCompiledPolicy");
    active.mockImplementationOnce(() => { throw new Error("Plan does not verify"); });
    await expect(service.start(actor, start)).rejects.toMatchObject({ code: "NATIVE_WEB_BLOCKED" });
    active.mockReturnValueOnce({ runtimePolicy: { toolPipeline: { approvalRequiredFor: ["NETWORK_EXTERNAL"] } } } as NonNullable<ReturnType<typeof plan.loadActiveCompiledPolicy>>);
    await expect(service.start(actor, start)).rejects.toMatchObject({ code: "NATIVE_WEB_BLOCKED" });
    // The signed rules speak about what an agent does on its own. In an ordinary project a person's choice is enough.
    initActionPolicy(workspace);
    const web = async () => (await service.configuration(actor)).providers.find(p => p.id === "anthropic")?.web;
    expect(await web()).toMatchObject({ available: true });
    const spoiled = readFileSync(actionPolicyPath(workspace));
    writeFileSync(actionPolicyPath(workspace), Buffer.concat([spoiled, Buffer.from("\n# changed\n")]));
    expect(await web()).toEqual({ available: false, message: "AMC could not check the rules here, so web search is off." });
    writeFileSync(actionPolicyPath(workspace), spoiled);
    // A regulated project waits for its owner, on the page and on the server.
    mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
    expect(await web()).toMatchObject({ available: false, message: expect.stringContaining("regulated project") });
    await expect(service.start(actor, start)).rejects.toMatchObject({ code: "NATIVE_WEB_BLOCKED" });
  } finally { await service.close(); }
});

const member = { principalId: "session:LOCAL_USER:owner", agentId: "desk", demo: false };
const choices = [
  { id: "stub", model: "fixed", local: true, credential: null },
  { id: "gemini", model: "required", local: false, credential: null },
  { id: "anthropic", model: "required", local: false, credential: { ref: "fixture", configured: true, source: "file" } }
] as const;

test.each([true, false])("Setup explains a chat without web search first, signed in: %s", signed => {
  const plan = vi.spyOn(setupPlans, "planTools").mockReturnValue(["fs.read"]);
  const state = vi.spyOn(search, "searchState");
  const workspace = process.env.AMC_HOME!;
  const options = webOptions(workspace, signed ? member : { ...member, thisComputer: true }, choices, true);
  expect(plan).toHaveBeenCalledWith(workspace, "desk");
  expect(state).not.toHaveBeenCalled();
  for (const option of options) expect(option.web).toEqual({ available: false,
    message: "The Setup of this agent does not name web search. Its chats do without it." });
});

test("an unreadable Setup gives every AI the same reason to leave the web off", () => {
  vi.spyOn(setupPlans, "planTools").mockImplementation(() => { throw new Error("Cannot verify"); });
  for (const option of webOptions(process.env.AMC_HOME!, member, choices, true)) {
    expect(option.web).toEqual({ available: false, message: "AMC could not check the rules here, so web search is off." });
  }
});

test.each([false, true])("Setup allows search at an AI company and through a workspace service when present: %s", present => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "web-plan-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", actionPolicy: false });
  vi.spyOn(setupPlans, "planTools").mockReturnValue(["web_search"]);
  if (present) {
    vi.spyOn(search, "searchState").mockReturnValue({ address: "https://search.example.org", company: null, problem: "" });
    vi.spyOn(rules, "kindOutcomes").mockReturnValue([{ actionClass: "NETWORK_EXTERNAL", outcome: "runs", afterYes: "runs",
      reasons: [], peopleNeeded: null, peopleHere: null, tools: ["web_search"], sentence: "Yes" }]);
  }
  const [practice, external, company] = webOptions(workspace, member, choices, true);
  expect(practice?.web?.available).toBe(false);
  expect(company?.web).toMatchObject({ available: true, message: expect.stringContaining("Anthropic") });
  expect(external?.web).toMatchObject(present ? { available: true, service: true, message: expect.stringContaining("search.example.org") }
    : { available: false, message: expect.stringContaining(search.NO_SERVICE) });
});
