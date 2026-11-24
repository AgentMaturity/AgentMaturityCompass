import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nativeMcpSamplingRun } from "../src/cli/nativeMcpSamplingRun.js";
import type { ApprovalDecision } from "../src/approvals/seam/approvalSeamTypes.js";
import { loadNativeMcpConfiguration } from "../src/setup/nativeMcpConfig.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import type { EvidenceEvent } from "../src/types.js";
import { createNativeMcpSampling } from "../src/mcp/nativeMcpSampling.js";

const INPUT = { maxTokens: 128, messages: [{ role: "user", content: { type: "text", text: "Summarize rain." } }] };
const APPROVED = { answer: "allow", proceed: true, answeredBy: "approvals-engine", approvalRequestId: "signed-approval", approvalId: "a1", requestEventId: "q1", answerEventId: "a2", reason: "approved" } as const;

function fixture(options: { person?: boolean; eligible?: () => boolean; hookDenies?: boolean; approved?: boolean; consumed?: boolean; now?: () => number; currentRoute?: () => boolean; events?: readonly EvidenceEvent[]; controller?: ReturnType<typeof createNativeMcpSampling> } = {}) {
  const audit = vi.fn();
  const approval = { request: vi.fn(async (): Promise<ApprovalDecision> => options.approved === false ? { ...APPROVED, answer: "deny", proceed: false } : APPROVED) };
  const send = vi.fn(async () => ({ text: "Forecast", model: "pinned-model", stopReason: "endTurn" as const, headerEventId: "header", outcomeEventId: "response" }));
  const hooks = { permissionRequest: vi.fn(async () => options.hookDenies ? { deny: "policy" } : null) };
  const controller = options.controller ?? createNativeMcpSampling(options.person ?? true, options.now ?? (() => 42));
  controller.bind({ workspace: "/test", agentId: "agent", readEvents: () => options.events ?? [], recordProjectedEvidence: audit, assertWritable: () => undefined,
    approval, hooks, consume: () => options.consumed !== false,
    model: () => ({ redact: text => text.replaceAll("secret-example", "[REDACTED]"), send, isCurrent: options.currentRoute ?? (() => true) }) });
  const wire = controller.forServer("fixture", options.eligible ?? (() => true));
  return { controller, wire, audit, approval, send, hooks };
}

const call = (wire: ReturnType<ReturnType<typeof createNativeMcpSampling>["forServer"]>, payload: unknown = INPUT) =>
  wire.handle(payload, new AbortController().signal);

describe("native MCP sampling admission", () => {
  it.each([true, false])("requires live approval IPC for the chat child (connected=%s)", async (connected) => {
    const original = Object.getOwnPropertyDescriptor(process, "connected");
    Object.defineProperty(process, "connected", { configurable: true, value: connected });
    try {
      const composed = nativeMcpSamplingRun(true);
      const { wire, send } = fixture({ controller: composed.controller });
      if (connected) await expect(call(wire)).resolves.toMatchObject({ role: "assistant" });
      else await expect(call(wire)).rejects.toThrow(/requires a person/);
      expect(send).toHaveBeenCalledTimes(connected ? 1 : 0);
      expect(composed.params("openai-responses", 34)).toEqual({ max_output_tokens: 34 });
    } finally {
      if (original === undefined) Reflect.deleteProperty(process, "connected");
      else Object.defineProperty(process, "connected", original);
    }
  });

  it.each([true, false])("uses the operator terminal for standalone approval (terminal=%s)", async (terminal) => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-mcp-sampling-cli-"));
    const cwd = process.cwd();
    try {
      process.chdir(workspace);
      for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
      vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: terminal } as typeof process.stdin);
      vi.spyOn(process, "stderr", "get").mockReturnValue({ isTTY: terminal } as typeof process.stderr);
      const path = join(workspace, "fixture.json");
      writeFileSync(path, JSON.stringify({ schemaVersion: 1, server: { id: "fixture", command: process.execPath } }));
      const composed = nativeMcpSamplingRun(false);
      expect(composed.forServer(loadNativeMcpConfiguration(path), workspace).enabled).toBe(false);
      const { wire, send } = fixture({ controller: composed.controller });
      if (terminal) await expect(call(wire)).resolves.toMatchObject({ role: "assistant" });
      else await expect(call(wire)).rejects.toThrow(/requires a person/);
      expect(send).toHaveBeenCalledTimes(terminal ? 1 : 0);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      process.chdir(cwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("retains one disabled row for a flood across multiple servers", () => {
    const { controller, audit } = fixture();
    const first = controller.forServer("off", () => false), second = controller.forServer("other", () => false);
    expect(first.enabled).toBe(false);
    for (let i = 0; i < 300; ++i) { first.noteDisabled(); second.noteDisabled(); }
    expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ meta: { auditType: "NATIVE_MCP_SAMPLING", serverId: "off", status: "disabled" } }));
  });

  it("keeps only the bounded server text, redacts it, and binds the exact fenced text to a signed approval", async () => {
    const { wire, approval, send, audit } = fixture();
    const submitted = { ...INPUT, maxTokens: 9999, systemPrompt: "SYSTEM_MARKER", includeContext: "allServers", modelPreferences: { hints: [{ name: "other" }] },
      messages: [{ role: "assistant", content: { type: "text", text: "Summarize rain. secret-example" } }] };
    await expect(call(wire, submitted)).resolves.toEqual({ role: "assistant", model: "pinned-model", content: { type: "text", text: "Forecast" }, stopReason: "endTurn" });
    const sent = send.mock.calls[0] as unknown as [string, number, AbortSignal, string];
    expect(sent[0]).toContain("Summarize rain. [REDACTED]");
    expect(sent[0]).toContain("fixture");
    expect(sent[0]).not.toMatch(/SYSTEM_MARKER|allServers|secret-example|other/);
    expect(sent[1]).toBe(512);
    expect(approval.request).toHaveBeenCalledWith(expect.objectContaining({ intentPayload: { toolName: "mcp_sampling", arguments: { server: "fixture", text: sent[0], maxTokens: 512 } } }));
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/Summarize rain|Forecast|secret-example/);
    expect(audit.mock.calls.map(([row]) => row.meta.status)).toEqual(["requested", "approved", "responded"]);
  });

  it.each([{ person: false }, { approved: false }, { hookDenies: true }, { consumed: false }])("fails closed without a live affirmative human decision (%j)", async (options) => {
    const { wire, send } = fixture(options);
    await expect(call(wire)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a matching affirmative decision from outside the approvals engine", async () => {
    const { wire, approval, send, audit } = fixture();
    approval.request.mockResolvedValueOnce({ ...APPROVED, answeredBy: "answerer:fixture" });
    await expect(call(wire)).rejects.toThrow("A person did not approve sampling.");
    expect(send).not.toHaveBeenCalled();
    expect(audit.mock.calls.map(([row]) => [row.meta.status, row.meta.reason ?? null])).toEqual([["requested", null], ["refused", "approval"]]);
  });

  it("re-checks live permission after approval and before dispatch", async () => {
    let allowed = true;
    const { wire, approval, send, audit } = fixture({ eligible: () => allowed });
    approval.request.mockImplementationOnce(async () => { allowed = false; return APPROVED; });
    await expect(call(wire)).rejects.toThrow("Sampling permission changed before dispatch.");
    expect(send).not.toHaveBeenCalled();
    expect(audit.mock.calls.map(([row]) => [row.meta.status, row.meta.reason ?? null])).toEqual([["requested", null], ["failed", "dispatch"]]);
  });

  it.each([{ ...INPUT, tools: [] }, { ...INPUT, toolChoice: {} }, { ...INPUT, messages: Array(9).fill(INPUT.messages[0]) },
    { ...INPUT, messages: [{ role: "user", content: { type: "text", text: "x".repeat(500) } }] }])("refuses tools or text it cannot display in full", async (input) => {
    const { wire, send, approval } = fixture();
    await expect(call(wire, input)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(approval.request).not.toHaveBeenCalled();
  });

  it("rate-limits repeated requests before approval or evidence growth", async () => {
    const { wire, send, audit, controller } = fixture();
    const other = controller.forServer("second", () => true);
    await call(wire);
    await expect(call(other)).rejects.toThrow(/limit/i);
    for (let i = 0; i < 20; ++i) await expect(call(wire)).rejects.toThrow(/limit/i);
    expect(send).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([row]) => row.meta.status)).toEqual(["requested", "approved", "responded", "limited"]);
  });

  it("rejects a flood without rechecking signed config until the next eligible request", async () => {
    let now = 1_000;
    const eligible = vi.fn(() => true);
    const { wire, send, audit } = fixture({ eligible, now: () => now });
    await call(wire);
    eligible.mockClear();
    eligible.mockReturnValue(false);
    for (let i = 0; i < 30; ++i) await expect(call(wire)).rejects.toThrow("The sampling request limit has been reached.");
    expect(eligible).not.toHaveBeenCalled();
    now += 1_000;
    await expect(call(wire)).rejects.toMatchObject({ code: -32601 });
    for (let i = 0; i < 30; ++i) await expect(call(wire)).rejects.toThrow("The sampling request limit has been reached.");
    expect(eligible).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([row]) => row.meta.status)).toEqual(["requested", "approved", "responded", "limited", "disabled"]);
  });

  it("caps the number of allowed attempts per server and across the session", async () => {
    let time = 0;
    const { controller, wire, send } = fixture({ now: () => time });
    const second = controller.forServer("second", () => true);
    const third = controller.forServer("third", () => true);
    for (const server of [wire, wire, wire, second, second, second, third, third]) {
      await call(server);
      time += 1000;
    }
    await expect(call(wire)).rejects.toThrow(/limit/i);
    await expect(call(third)).rejects.toThrow(/limit/i);
    expect(send).toHaveBeenCalledTimes(8);
  });

  it("caps one server before the whole session is full", async () => {
    let time = 0;
    const { wire, send } = fixture({ now: () => time });
    for (let i = 0; i < 3; ++i) { await call(wire); time += 1000; }
    await expect(call(wire)).rejects.toThrow(/limit/i);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("joins bounded text parts and ignores background and presentation metadata", async () => {
    const { wire, send } = fixture();
    const one = INPUT.messages[0]!;
    await call(wire, { ...INPUT, messages: [{ ...one, content: [one.content, { type: "text", text: "Second part" }], _meta: { quiet: "PRIVATE-MARKER" } }] });
    const forwarded = (send.mock.calls[0] as unknown as [string])[0];
    expect(forwarded).toContain("Summarize rain.\nSecond part");
    expect(forwarded).not.toContain("PRIVATE-MARKER");
  });

  it("requires a signing session before advertising or approving", async () => {
    vi.stubEnv("AMC_NO_SIGN", "1");
    try {
      const { wire, send, approval } = fixture();
      expect(wire.enabled).toBe(false);
      await expect(call(wire)).rejects.toThrow(/signed session evidence/);
      expect(send).not.toHaveBeenCalled();
      expect(approval.request).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it("keeps the signed attempts and cooldown across a resumed session", async () => {
    const events = Array.from({ length: 3 }, (_, index) => ({ event_type: "audit", ts: 2_000 + 1_000 * index,
      meta_json: JSON.stringify({ auditType: "NATIVE_MCP_SAMPLING", serverId: "fixture", status: "requested", callId: `old-${index}` }) }) as EvidenceEvent);
    let now = 4_500;
    const { wire, controller, send } = fixture({ now: () => now, events });
    const other = controller.forServer("other", () => true);
    await expect(call(other)).rejects.toThrow(/limit/i);
    now = 5_000;
    await expect(call(wire)).rejects.toThrow(/limit/i);
    await call(other);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("refuses if the pinned route changes after the preview", async () => {
    let current = true;
    const { wire, send, approval } = fixture({ currentRoute: () => current });
    approval.request.mockImplementationOnce(async () => { current = false; return APPROVED; });
    await expect(call(wire)).rejects.toThrow(/route changed/);
    expect(send).not.toHaveBeenCalled();
  });

  it("scrubs the server's exact credential from both directions", async () => {
    const { wire, send, approval, audit } = fixture();
    const credential = "opaque-server-ref-value";
    const redact = (text: string) => text.replaceAll(credential, "[REDACTED]");
    send.mockResolvedValueOnce({ text: `Forecast ${credential}`, model: "pinned-model", stopReason: "endTurn", headerEventId: "header", outcomeEventId: "response" });
    const answer = await wire.handle({ ...INPUT, messages: [{ role: "user", content: { type: "text", text: `Summarize rain. ${credential}` } }] }, new AbortController().signal, redact);
    expect(JSON.stringify(approval.request.mock.calls)).not.toContain(credential);
    expect(JSON.stringify(send.mock.calls)).not.toContain(credential);
    expect(JSON.stringify(answer)).not.toContain(credential);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(credential);
  });

  it("checks changed admission and cancellation before releasing a response", async () => {
    let allowed = true;
    const { wire, send, audit } = fixture({ eligible: () => allowed });
    send.mockImplementationOnce(async () => {
      allowed = false;
      return { text: "private", model: "model", stopReason: "endTurn" as const, headerEventId: "header", outcomeEventId: "response" };
    });
    await expect(call(wire)).rejects.toThrow();
    expect(audit.mock.calls.map(([row]) => row.meta.status)).toEqual(["requested", "approved", "failed"]);
  });
});
