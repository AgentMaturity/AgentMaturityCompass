import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeApprovalRaised } from "../src/cli/nativeApprovalRaised.js";

/**
 * What `agent-loop run` does when its approval gate raises a question: under native chat the request goes to the chat
 * over IPC, and any failure of that channel cancels the turn (never a silent wait); otherwise the terminal gets the
 * authenticated, digest-bound review instructions. process.send and process.emit are stubbed: the test worker's own
 * IPC channel and SIGINT listeners are never touched.
 */
const REQUEST = `apprreq_${"0a".repeat(16)}`;
const event = { approvalId: "apr_1", approvalRequestId: REQUEST, toolCallId: "call_1", toolName: "fs.write" };
let errors: string[];
let io: { log: (line: string) => void; error: (line: string) => void; fail: () => void };
const originalSend = Object.getOwnPropertyDescriptor(process, "send");
const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");

/** Swap the IPC channel only for the synchronous call, so the test runner's own messages always use the real one. */
function withChannel(send: unknown, connected: boolean, act: () => void): void {
  Object.defineProperty(process, "send", { value: send, configurable: true, writable: true });
  Object.defineProperty(process, "connected", { value: connected, configurable: true, writable: true });
  try { act(); } finally {
    if (originalSend) Object.defineProperty(process, "send", originalSend); else delete (process as { send?: unknown }).send;
    if (originalConnected) Object.defineProperty(process, "connected", originalConnected); else delete (process as { connected?: unknown }).connected;
  }
}

let emit: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = [];
  io = { log: vi.fn(), error: (line) => { errors.push(line); }, fail: vi.fn() };
  const realEmit = process.emit.bind(process) as (name: string, ...args: unknown[]) => boolean;
  // Only SIGINT is held back; every other event (the runner's IPC messages among them) still reaches its listeners.
  emit = vi.spyOn(process, "emit").mockImplementation(((name: string, ...args: unknown[]) => name === "SIGINT" ? true : realEmit(name, ...args)) as typeof process.emit);
});
afterEach(() => { emit.mockRestore(); });

describe("under native chat", () => {
  it("hands the request to the chat over IPC with the call it asks about", () => {
    const send = vi.fn();
    withChannel(send, true, () => nativeApprovalRaised({ interactiveApprovals: true }, io, "agent-1")({ ...event, display: { arguments: { path: "a.txt" } } }));
    expect(send).toHaveBeenCalledWith({ type: "amc/native-approval-raised", v: 1, agentId: "agent-1", approvalId: "apr_1", approvalRequestId: REQUEST,
      call: { toolName: "fs.write", arguments: { path: "a.txt" } } }, expect.any(Function));
    send.mock.calls[0]![1](null);
    expect(errors).toEqual([]);
    expect(emit).not.toHaveBeenCalledWith("SIGINT");
  });

  it("cancels the turn when the request could not be delivered", () => {
    const send = vi.fn();
    withChannel(send, true, () => nativeApprovalRaised({ interactiveApprovals: true }, io, "agent-1")(event));
    send.mock.calls[0]![1](new Error("channel closed"));
    expect(errors).toEqual(["Could not deliver the actual approval request to native chat; cancelling this turn."]);
    expect(emit).toHaveBeenCalledWith("SIGINT");
  });

  it("cancels the turn when sending throws", () => {
    withChannel(() => { throw new Error("ERR_IPC_CHANNEL_CLOSED"); }, true, () => nativeApprovalRaised({ interactiveApprovals: true }, io, "agent-1")(event));
    expect(errors).toEqual(["Native approval IPC failed; cancelling this turn."]);
    expect(emit).toHaveBeenCalledWith("SIGINT");
  });

  it.each([["no channel", undefined, true], ["a disconnected channel", vi.fn(), false]])("cancels the turn with %s", (_name, send, connected) => {
    withChannel(send, connected as boolean, () => nativeApprovalRaised({ interactiveApprovals: true }, io, "agent-1")(event));
    expect(errors).toEqual(["The native approval channel disconnected; cancelling this turn."]);
    expect(emit).toHaveBeenCalledWith("SIGINT");
    if (typeof send === "function") expect(send).not.toHaveBeenCalled();
  });
});

describe("at a terminal", () => {
  // The instructions look the request up in the working folder: an empty throwaway workspace, never the repository.
  const originalCwd = process.cwd();
  let workspace: string;
  beforeEach(() => { workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-approval-raised-"))); process.chdir(workspace); });
  afterEach(() => { process.chdir(originalCwd); rmSync(workspace, { recursive: true, force: true }); });
  const inspect = `approvals show --agent agent-1 ${REQUEST}`;

  it("prints the review instructions for the request, which offer no decision for a request it cannot confirm", () => {
    nativeApprovalRaised({}, io, "agent-1")(event);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("The pending native approval could not be confirmed against its signed request and current context.");
    expect(errors[0]).toContain(inspect);
    expect(emit).not.toHaveBeenCalledWith("SIGINT");
  });

  it("shows what an MCP sampling request asks for before the instructions, when it can be shown whole", () => {
    nativeApprovalRaised({}, io, "agent-1")({ ...event, toolName: "mcp_sampling", display: { arguments: { prompt: "summarise the file" } } });
    expect(errors[0]).toBe("Call the tool \"mcp_sampling\"");
    expect(errors.slice(1, -1).join("\n")).toContain("summarise the file");
    expect(errors.at(-1)).toContain(inspect);
  });

  it("shows no partial preview of a sampling request it cannot read, and none without a display", () => {
    nativeApprovalRaised({}, io, "agent-1")({ ...event, toolName: "mcp_sampling", display: { rawArguments: "{not json" } });
    expect(errors).toHaveLength(1);
    nativeApprovalRaised({}, io, "agent-1")({ ...event, toolName: "mcp_sampling" });
    expect(errors).toHaveLength(2);
    expect(errors[1]).toContain(inspect);
  });
});
