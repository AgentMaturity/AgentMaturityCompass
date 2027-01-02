import { expect, test, vi } from "vitest";
import { handOver } from "../src/agent/handOver.js";
import { helpersThatAsk } from "../src/agent/helperQuestions.js";
import { withReadingHelpers } from "../src/agent/readingHelpers.js";
import { ToolPictures, broughtByTool } from "../src/agent/toolPictures.js";
import type { EvidenceEvent } from "../src/types.js";

const io = vi.hoisted(() => ({ closed: vi.fn(), driver: vi.fn(), visible: vi.fn(), media: vi.fn() }));
vi.mock("../src/rules/commandsWanted.js", () => ({ staysClosed: io.closed }));
vi.mock("../src/tools/builtin/askUserTool.js", () => ({
  askedItems: (a: unknown) => a,
  needOf: () => undefined,
  askParameters: vi.fn(),
  needWords: () => ""
}));
vi.mock("../src/tools/toolRegistry.js", () => ({ defineTool: (tool: unknown) => tool }));
vi.mock("../src/budgets/displayEvents.js", () => ({ readDisplayEvents: () => [{ session_id: "earlier" }, { session_id: "other" }] }));
vi.mock("../src/budgets/aboutUsage.js", () => ({
  aboutCost: () => ({ attributedSubtotalUsd: 2, estimatedRequests: 1 }),
  priorUse: () => ({ priorTokens: 20 }),
  requestsOf: () => []
}));
vi.mock("../src/budgets/nativeCostProjection.js", () => ({ projectNativeCost: vi.fn(), sentRequests: () => [] }));
vi.mock("../src/agent/delegationIdentity.js", () => ({ rootIdentity: () => ({}) }));
vi.mock("../src/agent/nativeToolCapabilities.js", () => ({ NATIVE_DELEGATION_CAPABILITIES: [{ name: "delegate" }, { name: "other" }] }));
vi.mock("../src/agent/subagentRunner.js", () => ({ createDriverRunner: io.driver }));
vi.mock("../src/agent/subagentSpawn.js", () => ({ NOT_STARTED: "Stopped: " }));
vi.mock("../src/agent/runLimits.js", () => ({
  limitFamily: () => ({ tokens: 0, usd: 0 }),
  childRunLimits: (_: unknown, family: unknown) => family
}));
vi.mock("../src/agent/toolSeam.js", () => ({ EMPTY_TOOL_SEAM: {} }));
vi.mock("../src/attachments/nativeImageInput.js", () => ({ MAX_NATIVE_IMAGES: 2, nativeImageMediaType: io.media }));
vi.mock("../src/acp/acpPromptInput.js", () => ({ acpSupportsImageInput: io.visible }));
vi.mock("../src/llm/providers/openaiCompatibleRoutes.js", () => ({ openaiCompatibleRouteFor: () => null }));
vi.mock("../src/agent/agentDriverSupport.js", () => ({ fenceToolContext: (text: string) => text }));
vi.mock("../src/session/loopEventMeta.js", () => ({ readLoopInboxMeta: (s: string) => JSON.parse(s) }));

test("an accepted question ends this answer once and the next turn starts fresh", async () => {
  const hand = handOver(),
    record = vi.fn();
  const tool = hand.tool(record) as unknown as { body: (request: unknown) => Promise<{ ok: boolean; output: string }> };
  const ask = () => tool.body({ workspace: "fixture", callId: "q", arguments: [{ question: "Which file?" }] });
  io.closed.mockResolvedValueOnce("refused").mockResolvedValue(null);
  expect(await ask()).toMatchObject({ ok: false, output: expect.stringContaining("refused") });
  expect(record).not.toHaveBeenCalled();
  expect((await ask()).ok).toBe(true);
  expect(await ask()).toMatchObject({ ok: false, output: expect.stringContaining("already") });
  expect(record).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ meta: expect.objectContaining({ callId: "q", count: 1, auditType: "NATIVE_QUESTION_READY" }) })
  );
  const inner = vi.fn(async () => ({ kind: "next" } as const));
  const step = hand.preStep(inner as unknown as Parameters<typeof hand.preStep>[0]) as unknown as (input: {
    step: number;
  }) => Promise<unknown>;
  expect(await step({ step: 2 })).toEqual({ kind: "reject", by: "question" });
  expect(await step({ step: 1 })).toEqual({ kind: "next" });
  expect(inner).toHaveBeenCalledOnce();
});

test("helper questions are settled in order and another helper can read while writes wait", async () => {
  const waits = { raised: vi.fn(), settled: vi.fn() },
    ask = helpersThatAsk(waits);
  type Helper = Parameters<typeof ask.asked>[0];
  const a = { childSessionId: "a", personThinks: vi.fn() } as unknown as Helper,
    b = { childSessionId: "b" } as Helper;
  for (const id of ["first", "second"]) ask.asked(a, { approvalRequestId: id, toolCallId: id });
  ask.answered(a, "first");
  expect(waits.raised).toHaveBeenLastCalledWith({ toolCallId: "a", approvalRequestId: "second" });
  ask.answered(a, "second");
  expect(waits.settled).toHaveBeenCalledWith("a");
  const plain = { actionClassOf: (name: string) => (name === "read" ? "READ_ONLY" : "WRITE"), execute: vi.fn() },
    gated = { execute: vi.fn() };
  const execute = async (helper: Helper, toolName: string) => {
    await ask
      .tools(helper, plain as unknown as Parameters<typeof ask.tools>[1], gated as unknown as Parameters<typeof ask.tools>[2])
      .execute({ toolName } as Parameters<ReturnType<typeof ask.tools>["execute"]>[0]);
  };
  await execute(a, "write");
  await execute(b, "read");
  await execute(b, "write");
  expect(plain.execute).toHaveBeenCalledOnce();
  expect(plain.execute.mock.calls[0]?.[0].beforeEffect()).toContain("One helper");
  expect(gated.execute).toHaveBeenCalledTimes(2);
  ask.ended(a);
  await execute(b, "write");
  expect(gated.execute).toHaveBeenCalledTimes(3);
});

test("helper startup accounts for earlier costs and records a stop before stopping", async () => {
  const session = {
    readEvents: () => [{ event_type: "agent_delegation_started", meta_json: '{"childSessionId":"earlier"}' }],
    recordProjectedEvidence: vi.fn()
  };
  const grantSubagents = vi.fn(),
    refusal = vi.fn(() => null),
    stop = vi.fn();
  const chat = withReadingHelpers(
    { agentId: "agent", sessionId: "s", workspace: "fixture", route: {}, runLimits: { limits: { about: true } } } as unknown as Parameters<
      typeof withReadingHelpers
    >[0],
    { refusal, minutes: 2, atOnce: 1, may: "read" } as Parameters<typeof withReadingHelpers>[1],
    undefined,
    "owner",
    { raised: vi.fn(), settled: vi.fn() }
  );
  const init = chat.init as unknown as { bindTools: (c: unknown) => void; onComposed: (c: unknown) => void };
  init.bindTools({ session, toolset: { grantSubagents, readiness: { shell: "none" } } });
  const grant = grantSubagents.mock.calls[0]?.[0] as { runner: (child: object) => Promise<unknown>; running: Map<string, () => void> };
  expect(grant).toMatchObject({ delegationScope: ["READ_ONLY"], maxDepth: 1, stopConditions: ["timeout-ms:120000"] });
  expect(await grant.runner({})).toMatchObject({ ok: false, reason: expect.stringContaining("not ready") });
  init.onComposed({ systemPrompt: "review", hooks: {} });
  io.driver.mockReturnValue(async () => ({ ok: true }));
  expect(await grant.runner({ childSessionId: "a" })).toEqual({ ok: true });
  expect(io.driver).toHaveBeenCalledWith(
    expect.objectContaining({ systemPrompt: "review", runLimits: { tokens: 20, usd: 2, about: true } })
  );
  const by = { surface: "chat", principalRef: "pat" } as Parameters<typeof chat.stop>[1];
  expect(chat.stop("missing", by)).toBe("finished");
  grant.running.set("a", stop);
  session.recordProjectedEvidence.mockImplementationOnce(() => {
    throw new Error("locked");
  });
  expect(() => chat.stop("a", by)).toThrow("locked");
  expect(stop).not.toHaveBeenCalled();
  expect(chat.stop("a", by)).toBe("stopped");
  expect(stop).toHaveBeenCalledOnce();
});

test("picture rejection drops only tool attachments and subsequent reads give a text explanation", () => {
  const events = [
    { id: "tool", event_type: "loop/inbox", meta_json: '{"origin":"tool"}' },
    { id: "a", event_type: "user/attachment", meta_json: '{"sourceInputEventId":"tool"}' },
    { id: "b", event_type: "user/attachment", meta_json: '{"sourceInputEventId":"person"}' }
  ] as EvidenceEvent[];
  expect(broughtByTool(events[1]!, events)).toBe(true);
  expect(broughtByTool(events[2]!, events)).toBe(false);
  const session = { readEvents: () => events, dropSurfaceRange: vi.fn() },
    inbox = { nextStep: [] as object[], insert: vi.fn() };
  type Args = ConstructorParameters<typeof ToolPictures>;
  const pictures = new ToolPictures(
    session as unknown as Args[0],
    inbox as unknown as Args[1],
    { providerId: "local", pinned: {} } as Args[2]
  );
  const picture = { name: "path/image.txt", bytes: Buffer.from("sample") };
  io.visible.mockReturnValue(true);
  io.media.mockReturnValue("image/png");
  pictures.accept(picture);
  expect(inbox.insert.mock.calls[0]?.[3].parts[1].image.filename).toBe("image.png");
  const fromTool = { origin: "tool", parts: [], inputEventId: "tool" };
  inbox.nextStep.push(fromTool, fromTool);
  pictures.accept(picture);
  expect(inbox.insert.mock.calls.at(-1)?.[1]).toContain("up to 2");
  pictures.takeBack([fromTool, { origin: "person", inputEventId: "person" }] as unknown as Parameters<typeof pictures.takeBack>[0]);
  expect(session.dropSurfaceRange).toHaveBeenCalledWith(expect.objectContaining({ originEventIds: ["a"] }));
  pictures.accept(picture);
  expect(inbox.insert.mock.calls.at(-1)?.[1]).toContain("does not take pictures");
});

test("a resumed chat charges its helper's search once against the next helper's limit", async () => {
  const display = await import("../src/budgets/displayEvents.js");
  const charge = (session_id: string, usd: number, auditType: string) => ({ session_id, ts: 1, event_type: "audit",
    meta_json: JSON.stringify({ auditType, usd, token: "search", request: 1 }) });
  const read = vi.spyOn(display, "readDisplayEvents").mockReturnValue([
    charge("earlier", 0.02, "NATIVE_WEB_EGRESS"), charge("earlier", 0.012, "NATIVE_WEB_SEARCH_COST"),
    charge("unrelated", 0.02, "NATIVE_WEB_SEARCH_COST")
  ] as EvidenceEvent[]);
  try {
    const chat = withReadingHelpers({ agentId: "agent", sessionId: "s", workspace: "fixture", route: {},
      runLimits: { limits: { maxCostUsd: 2.01, about: true } } } as unknown as Parameters<typeof withReadingHelpers>[0],
      { refusal: () => null, minutes: 2, atOnce: 1, may: "chat" }, undefined, "owner", { raised: vi.fn(), settled: vi.fn() });
    const init = chat.init as unknown as { bindTools(c: object): void; runLimits: { family: { usd: number } } };
    init.bindTools({ session: { readEvents: () => [{ event_type: "agent_delegation_started", meta_json: '{"childSessionId":"earlier"}' }] },
      toolset: { grantSubagents: vi.fn(), readiness: { shell: "none" } } });
    expect(init.runLimits.family.usd).toBeCloseTo(2.012, 6);
  } finally { read.mockRestore(); }
});
