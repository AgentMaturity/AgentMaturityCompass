import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { liveThinking, liveWords, startLiveSteps } from "../src/cli-agent-live-steps.js";
import { prepareAcpNativeSession } from "../src/acp/acpNativeSession.js";
import {
  assertAcpRouteContent,
  acpSupportsImageInput,
  nativeImagesToAcp,
  nativePartsToAcp,
  requiresOrderedPrompt,
  orderedPrompt,
  flattenPrompt,
  type AcpPromptRoute
} from "../src/acp/acpPromptInput.js";

const io = vi.hoisted(() => ({
  open: vi.fn(),
  mount: vi.fn(),
  review: vi.fn(),
  gate: vi.fn(),
  resume: vi.fn(),
  audit: vi.fn(),
  stop: vi.fn(),
  close: vi.fn(),
  release: vi.fn(),
  cancel: vi.fn(),
  reconcile: vi.fn(),
  project: vi.fn(),
  last: vi.fn(),
  events: vi.fn()
}));
vi.mock("../src/shield/attachmentDetonation.js", () => ({ detonateAttachment: () => ({ safe: true }) }));
vi.mock("../src/agent/agentSession.js", () => ({ openAgentSession: io.open, resumeAgentSession: io.resume }));
vi.mock("../src/agent/readingHelpers.js", () => ({}));
vi.mock("../src/agent/toolSeam.js", () => ({ EMPTY_TOOL_SEAM: {} }));
vi.mock("../src/agent/approvalGate.js", () => ({ gateToolCallsOnApproval: io.gate }));
vi.mock("../src/approvals/seam/approvalSeam.js", () => ({ ApprovalSeam: class {} }));
vi.mock("../src/mcp/nativeMcpClient.js", () => ({ mountNativeMcpServerForSession: io.mount }));
vi.mock("../src/mcp/mcpNeeds.js", () => ({ mcpNeedsFrom: () => ({ notes: "needed" }) }));
vi.mock("../src/mcp/mountChosenServers.js", () => ({
  McpServerNeeded: class extends Error {},
  async mountChosenServers({
    servers,
    signal,
    start
  }: Parameters<typeof import("../src/mcp/mountChosenServers.js").mountChosenServers>[0]) {
    return { mounted: [{ mount: await start({ ...servers[0]!, review: { ...servers[0]!.review, mayStart: () => undefined } }, signal, true) }], leftOut: [] };
  }
}));
vi.mock("../src/mcp/nativeMcpAudit.js", () => ({}));
vi.mock("../src/setup/nativeMcpConfig.js", () => ({
  NativeMcpConfigError: class extends Error {},
  reviewNativeMcpConfigurations: io.review,
  reviewedNativeMcpApprovalOptions: () => ({}),
  resolveNativeMcpServer: async () => ({ id: "notes" })
}));
vi.mock("../src/mcp/nativeMcpSampling.js", () => ({ disabledNativeMcpSampling: () => vi.fn() }));
vi.mock("../src/mcp/nativeMcpServerSampling.js", () => ({ NativeMcpSamplingRefused: class extends Error {} }));
vi.mock("../src/prompt/context/nativeResourceStatus.js", () => ({
  bindNativeMcpResourceStatus: () => "notes",
  projectNativeResourceStatus: ({ mcp }: { mcp: string[] }) => ({ mcp })
}));
vi.mock("../src/rules/commandQuestions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/commandQuestions.js")>(),}));
vi.mock("../src/skills/skillTurn.js", () => ({ workspaceSkillRoots: () => [] }));
vi.mock("../src/lifecycle/admitNativeUpdate.js", () => ({ NativeUpdatePolicyRefused: class extends Error {} }));
vi.mock("../src/acp/acpClientServers.js", () => ({ EDITOR_SERVERS_LEFT_OUT: "left-out" }));
vi.mock("../src/acp/acpPersonWait.js", () => ({
  PersonWaits: class {
    track(value: unknown) {
      return value;
    }
    timeCalls(value: unknown) {
      return value;
    }
    current() {
      return null;
    }
  }
}));
vi.mock("../src/acp/acpCommittedStream.js", () => ({ COMMITTED_CURSOR_START: { projected: 0 }, projectCommittedTail: io.project }));
vi.mock("../src/ledger/encryption/ledgerCipher.js", () => ({ evidenceWithOpenedMetadata: (_: string, row: unknown) => row }));
vi.mock("../src/session/readNativeSessionEvents.js", () => ({ readNativeSessionEvents: io.last }));
vi.mock("../src/setup/nativeChatSteps.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/setup/nativeChatSteps.js")>(), LIVE_STEP: "step ", createStepReader: () => ({ read: () => ({ kind: "call" }) }) }));
vi.mock("../src/llm/request/anthropicMessagesEncoder.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/request/anthropicMessagesEncoder.js")>(), ANTHROPIC_MESSAGES_ENCODER_ID: "anthropic" }));
vi.mock("../src/llm/request/openaiResponsesEncoder.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/request/openaiResponsesEncoder.js")>(), OPENAI_RESPONSES_ENCODER_ID: "responses" }));
vi.mock("../src/llm/request/openaiChatEncoder.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/request/openaiChatEncoder.js")>(), OPENAI_CHAT_ENCODER_ID: "chat" }));
vi.mock("../src/llm/providers/geminiContract.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/providers/geminiContract.js")>(), GEMINI_CONTENT_ID: "gemini" }));
vi.mock("../src/llm/providers/ollamaContract.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/providers/ollamaContract.js")>(), OLLAMA_CHAT_ID: "ollama" }));
vi.mock("../src/llm/providers/deepseekContract.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/providers/deepseekContract.js")>(), DEEPSEEK_CHAT_ID: "deepseek" }));

const workspace = process.env.AMC_HOME!;
type Options = Parameters<typeof prepareAcpNativeSession>[0];
const options = (): Options => ({
  session: { workspace, sessionId: "chat", agentId: "shop" } as Options["session"],
  signal: new AbortController().signal,
  initiator: "owner",
  onApprovalRaised: vi.fn()
});
beforeEach(() => {
  vi.resetAllMocks();
  const session = { release: io.release, close: io.close, cancel: io.cancel, reconcileOnResume: io.reconcile };
  io.resume.mockReturnValue(session);
  io.open.mockImplementation((init: { bindTools: (context: unknown) => void }) => {
    init.bindTools({
      session: { recordProjectedEvidence: io.audit },
      toolset: {
        background: {
          list: () => [{ id: "job" }],
          stop: (id: string, record: () => void) => {
            record();
            return io.stop(id);
          }
        }
      }
    });
    return session;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
test("a background stop records who requested it before stopping the job", async () => {
  const session = await prepareAcpNativeSession(options());
  expect(session.backgroundCommands?.()).toEqual([{ id: "job" }]);
  expect(session.personWait?.()).toBeNull();
  const owner = { surface: "acp", principalRef: "pat" } as Parameters<NonNullable<typeof session.stopBackgroundCommand>>[1];
  io.audit.mockImplementationOnce(() => {
    throw new Error("cannot record");
  });
  expect(() => session.stopBackgroundCommand?.("job", owner)).toThrow("cannot record");
  expect(io.stop).not.toHaveBeenCalled();
  io.stop.mockReturnValue(true);
  expect(session.stopBackgroundCommand?.("job", owner)).toBe(true);
  expect(io.audit).toHaveBeenLastCalledWith(
    expect.objectContaining({ meta: expect.objectContaining({ jobId: "job", principalRef: "pat" }) })
  );
  session.noteServersLeftOut?.(["one"]);
  expect(io.audit).toHaveBeenLastCalledWith(expect.objectContaining({ meta: { auditType: "left-out", servers: ["one"] } }));
  await Promise.all([session.close(), session.close()]);
  expect(io.close).toHaveBeenCalledOnce();
});
test("a failed recovery releases the writer and never seals it", async () => {
  io.reconcile.mockRejectedValue(new Error("recovery failed"));
  await expect(prepareAcpNativeSession({ ...options(), claimant: {} as NonNullable<Options["claimant"]> })).rejects.toThrow(
    "recovery failed"
  );
  expect(io.release).toHaveBeenCalledOnce();
  expect(io.close).not.toHaveBeenCalled();
});
test("cancelled or unapproved starts create no session", async () => {
  await expect(prepareAcpNativeSession({ ...options(), signal: AbortSignal.abort() })).rejects.toThrow("cancelled");
  await expect(prepareAcpNativeSession({ ...options(), mcp: { path: "fixture" } as NonNullable<Options["mcp"]> })).rejects.toThrow(
    "signed approvals"
  );
  expect(io.open).not.toHaveBeenCalled();
});
test("PDFs stay on supported routes and local image input rejects GIFs", () => {
  const route = (encoderId: string) => ({ encoderId, encoderVersion: 1 } as NonNullable<Parameters<typeof assertAcpRouteContent>[0]>);
  const pdf = [{ type: "image", mimeType: "application/pdf" }];
  expect(() => assertAcpRouteContent(route("responses"), pdf)).not.toThrow();
  expect(() => assertAcpRouteContent(route("chat"), pdf)).toThrow("no PDF");
  expect(() => assertAcpRouteContent(route("ollama"), [{ type: "image", mimeType: "image/gif" }])).toThrow("PNG, JPEG and WebP");
});
test("the terminal sends a committed list before words and stops displaying after a verification failure", () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
  io.events.mockReturnValueOnce([]).mockReturnValue([{ id: "row" }]);
  io.project.mockReturnValueOnce({
    cursor: { projected: 1 },
    updates: [
      {
        eventId: "row",
        update: {
          sessionUpdate: "plan",
          entries: [{ content: "Read" }],
          _meta: { "dev.agentmaturity.amc": { listKind: "todo", sourceStatuses: ["open"] } }
        }
      }
    ]
  });
  const stop = startLiveSteps({ sessionId: "chat", readEvents: io.events }, workspace);
  try {
    liveWords(true);
    liveThinking();
    expect(lines).toEqual([
      'step {"kind":"chat","sessionId":"chat"}\n',
      'step {"kind":"list","name":"todo","items":[{"text":"Read","status":"open"}]}\n'
    ]);
    liveWords(false);
    liveThinking();
    expect(lines.at(-1)).toContain('"thinking"');
    io.events.mockImplementation(() => {
      throw new Error("unverified");
    });
    vi.advanceTimersByTime(300);
    expect(lines.filter((line) => line.includes('"lost"'))).toHaveLength(1);
  } finally {
    stop();
  }
  expect(io.last).not.toHaveBeenCalled();
});
test("editor sessions gate chosen tools, refuse sampling and close mounted servers only once", async () => {
  const close = vi.fn();
  io.review.mockReturnValue([
    { config: { config: { server: { id: "notes" } } }, review: { capabilities: [{ name: "mcp_read" }, { name: "local" }] } }
  ]);
  io.mount.mockResolvedValue({ close, untrustedFindings: ["review description"] });
  const base = options();
  const session = await prepareAcpNativeSession({
    ...base,
    session: { ...base.session, tools: "workspace", journalAllCalls: true },
    approval: { actionClass: "WRITE_HIGH", riskTier: "high" },
    mcp: { path: "notes.json", sha256: "digest" } as NonNullable<Options["mcp"]>
  });
  expect(io.review).toHaveBeenCalledWith(["notes.json"], ["digest"], workspace, "WRITE_HIGH");
  expect(io.gate).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ detached: true, remarks: false }));
  const init = io.open.mock.calls[0]![0];
  expect(init.chosenBesideList).toEqual(["mcp_read"]);
  expect(init.resourceStatus()).toEqual({ mcp: ["notes"], extensions: null });
  expect(init.untrustedFindings()).toEqual(["review description"]);
  const [mount, sampling] = io.mount.mock.calls[0]!;
  expect(sampling.enabled).toBe(false);
  await expect(sampling.handle()).rejects.toThrow("Sampling is disabled");
  session.cancel({ kind: "user" }, "acp");
  expect(io.cancel).toHaveBeenCalledWith({ kind: "user" }, "acp");
  expect(mount.signal.aborted).toBe(false);
  await session.release?.();
  await session.close();
  expect(mount.signal.aborted).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(io.release).toHaveBeenCalledOnce();
  expect(io.close).not.toHaveBeenCalled();
});

const png = {
  type: "image",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII="
};
test("editor prompts preserve image order and turn resource links into references", () => {
  const text = { type: "text", text: "compare" };
  const link = { type: "resource_link", uri: "file:///note" };
  const reference = "[linked resource: file:///note]";
  expect(requiresOrderedPrompt([text, link, png])).toBe(false);
  const flat = flattenPrompt([text, link, png], true);
  expect(flat.text).toBe("compare\n" + reference);
  expect(nativeImagesToAcp(flat.images)).toEqual([png]);
  const mixed = [text, png, link];
  expect(requiresOrderedPrompt(mixed)).toBe(true);
  expect(() => flattenPrompt(mixed, true)).toThrow("without reordering");
  expect(() => orderedPrompt(mixed, false)).toThrow("unsupported");
  expect(nativePartsToAcp(orderedPrompt(mixed, true))).toEqual([text, png, { type: "text", text: reference }]);
});
test("empty or unsupported editor content cannot be silently dropped", () => {
  expect(nativeImagesToAcp()).toEqual([]);
  expect(() => flattenPrompt([], true)).toThrow("must contain text");
  expect(() => flattenPrompt([png], false)).toThrow("unsupported");
  expect(() => flattenPrompt([{ type: "audio" }], true)).toThrow("cannot be silently discarded");
  expect(() => orderedPrompt([png, { type: "audio" }], true)).toThrow("cannot be discarded");
  expect(() => flattenPrompt([{ type: "image", uri: "file:///note" }], true)).toThrow("not fetched");
});
test("an image capability must agree with the protocol and encoder version", () => {
  const route = (encoderId: string, encoderVersion: number, protocol: string) =>
    ({ encoderId, encoderVersion, capabilities: { features: { "image-input": "supported" }, protocol } } as AcpPromptRoute);
  expect(acpSupportsImageInput()).toBe(false);
  expect(acpSupportsImageInput(route("anthropic", 4, "anthropic-messages"))).toBe(true);
  expect(acpSupportsImageInput(route("responses", 2, "openai-responses"))).toBe(false);
  expect(acpSupportsImageInput(route("responses", 3, "openai-responses"))).toBe(true);
  expect(acpSupportsImageInput(route("responses", 7, "openai-responses"))).toBe(false);
  expect(acpSupportsImageInput(route("chat", 7, "openai-chat-completions"))).toBe(true);
  expect(acpSupportsImageInput(route("chat", 4, "openai-responses"))).toBe(false);
  expect(acpSupportsImageInput(route("gemini", 2, "gemini-generate-content"))).toBe(true);
  expect(acpSupportsImageInput(route("deepseek", 3, "deepseek-chat-completions"))).toBe(true);
  expect(acpSupportsImageInput(route("ollama", 1, "ollama-chat"))).toBe(true);
});
