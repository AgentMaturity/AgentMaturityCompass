import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P2-02: what ToolHub evidence stores of a tool payload. Where the workspace opted in to protected data, a tool_result's
 * signed `protectedFields` are redacted under `result`; a tools config whose signature does not verify (or cannot be
 * read) stores nothing of the body; an unsigned config adds no fields. Whether the workspace opted in and what the
 * verified config says are stubbed here (both have their own tests); the redaction and the ledger rows are real logic.
 */
const stub = vi.hoisted(() => ({
  optedIn: false,
  snapshot: (): { config: unknown; signatureExists: boolean } => ({ config: null, signatureExists: false }),
  protectedFields: undefined as Record<string, string> | undefined
}));

vi.mock("../src/dataflow/processorRegistry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/dataflow/processorRegistry.js")>()),
  protectedDataOptedIn: () => stub.optedIn
}));
vi.mock("../src/toolhub/toolhubValidators.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/toolhub/toolhubValidators.js")>()),
  loadVerifiedToolsConfigSnapshot: () => stub.snapshot(),
  findToolDefinition: () => (stub.protectedFields === undefined ? undefined : { protectedFields: stub.protectedFields })
}));

const { appendToolEvidenceWithReceipt, redactedEvidenceValue } = await import("../src/toolhub/toolhubReceipts.js");

interface Row { eventType: string; payload: string; meta: Record<string, unknown>; receipt?: Record<string, unknown> }
let workspace: string;
let rows: Row[];
const ledger = {
  maxPayloadBytesPerEvent: 1_000_000,
  appendEvidenceWithReceipt: (row: Row) => { rows.push(row); return { id: `ev_${rows.length}`, receipt: `receipt_${rows.length}` }; },
  appendEvidence: (row: Row) => { rows.push(row); return `ev_${rows.length}`; }
};

const append = (params: { toolName?: string; eventType: "tool_action" | "tool_result" | "audit"; payload: Record<string, unknown>; extraMeta?: Record<string, unknown> }) =>
  appendToolEvidenceWithReceipt({ ledger: ledger as never, workspace, sessionId: "s1", agentId: "agent-1", toolName: params.toolName ?? "crm.lookup", ...params });

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-toolhub-receipts-"));
  rows = [];
  stub.optedIn = false;
  stub.snapshot = () => ({ config: null, signatureExists: false });
  stub.protectedFields = undefined;
});
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); });

describe("tool_result payloads in an opted-in workspace", () => {
  beforeEach(() => { stub.optedIn = true; });

  it("redacts the signed config's declared fields under result, and every repeat of their values", () => {
    stub.snapshot = () => ({ config: { tools: [] }, signatureExists: true });
    stub.protectedFields = { "patient.name": "phi" };
    const out = append({ eventType: "tool_result", payload: { result: { patient: { name: "Ada Quill", ward: "B" }, alias: "Ada Quill" } } });
    expect(out).toEqual({ eventId: "ev_1", receipt: "receipt_1" });
    expect(rows[0]!.payload).not.toContain("Ada Quill");
    expect(JSON.parse(rows[0]!.payload).result.patient.ward).toBe("B");
    expect(rows[0]!.meta).toMatchObject({ toolName: "crm.lookup", trustTier: "OBSERVED", agentId: "agent-1", bodyRedacted: true });
    expect(rows[0]!.receipt).toMatchObject({ kind: "tool_result", providerId: "toolhub", model: null, bodySha256: rows[0]!.meta.bodySha256 });
  });

  it("stores nothing of the body when the tools config signature does not verify", () => {
    stub.snapshot = () => ({ config: null, signatureExists: true });
    append({ eventType: "tool_result", payload: { result: { secret: "s3cr3t-value" } } });
    expect(rows[0]!.payload).toBe("\"[REDACTED]\"");
    expect(rows[0]!.meta.bodyRedacted).toBe(true);
  });

  it("stores nothing of the body when the tools config cannot be read", () => {
    stub.snapshot = () => { throw new Error("EACCES"); };
    append({ eventType: "tool_result", payload: { result: { secret: "s3cr3t-value" } } });
    expect(rows[0]!.payload).toBe("\"[REDACTED]\"");
  });

  it("adds no declared fields for an unsigned config, or a tool that declares none", () => {
    append({ eventType: "tool_result", payload: { result: { plain: "visible" } } });
    stub.snapshot = () => ({ config: { tools: [] }, signatureExists: true });
    stub.protectedFields = {};
    append({ eventType: "tool_result", payload: { result: { plain: "visible" } } });
    for (const row of rows) expect(JSON.parse(row.payload)).toEqual({ result: { plain: "visible" } });
  });

  it("does not look up declared fields for a tool_action or an audit", () => {
    stub.snapshot = () => { throw new Error("must not be read"); };
    append({ eventType: "tool_action", payload: { args: { q: "visible" } } });
    append({ eventType: "audit", payload: { auditType: "TOOL_ALLOWED" } });
    expect(JSON.parse(rows[0]!.payload)).toEqual({ args: { q: "visible" } });
    expect(rows[1]!.meta).toMatchObject({ auditType: "TOOL_ALLOWED", bodyRedacted: false });
  });

  it("redacts a copy of call facts for evidence meta, and passes undefined through", () => {
    expect(redactedEvidenceValue(workspace, undefined)).toBeUndefined();
    expect(redactedEvidenceValue(workspace, { path: "notes.txt" })).toEqual({ path: "notes.txt" });
  });
});

describe("outside an opted-in workspace", () => {
  it("returns call facts unchanged", () => {
    const value = { path: "a.txt" };
    expect(redactedEvidenceValue(workspace, value)).toBe(value);
  });

  it("records a tool_action with its receipt and the caller's extra meta", () => {
    append({ eventType: "tool_action", payload: { args: { path: "a.txt" } }, extraMeta: { callId: "c1" } });
    expect(rows[0]).toMatchObject({ eventType: "tool_action", meta: { callId: "c1", bodyRedacted: false } });
    expect(JSON.parse(rows[0]!.payload)).toEqual({ args: { path: "a.txt" } });
  });

  it("records an audit with the redacted payload copied into its meta, never the raw object", () => {
    const out = append({ eventType: "audit", payload: { auditType: "TOOL_DENIED", reason: "allowlist" }, extraMeta: { callId: "c2" } });
    expect(out).toEqual({ eventId: "ev_1" });
    expect(rows[0]).toMatchObject({ eventType: "audit", meta: { auditType: "TOOL_DENIED", reason: "allowlist", callId: "c2", toolName: "crm.lookup" } });
  });

  it("summarises an fs.read result over the per-event cap instead of storing its output", () => {
    const big = { result: { bytes: 5_000, output: "x".repeat(5_000) } };
    const capped = { ...ledger, maxPayloadBytesPerEvent: 1_000 };
    appendToolEvidenceWithReceipt({ ledger: capped as never, workspace, sessionId: "s1", agentId: "a", toolName: "fs.read", eventType: "tool_result", payload: big });
    const stored = JSON.parse(rows[0]!.payload) as { result: Record<string, unknown> };
    expect(stored.result).toMatchObject({ bytes: 5_000, outputOmitted: true });
    expect(stored.result.output).toBeUndefined();
    expect(typeof stored.result.redactedPayloadSha256).toBe("string");
  });
});
