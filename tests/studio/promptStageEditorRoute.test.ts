/**
 * Drives serveStageEditor on a loopback server (port 0). The signed stage store, snapshot edits, vault and local
 * preview are replaced so each request path, refusal and error mapping is checked directly;
 * managedPromptStageStudio.test.ts runs the same editor against a real signed workspace through Studio.
 */
import { createServer, request, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  promptStageHistory: vi.fn((): Array<{ event: string }> => []),
  preparePromptStage: vi.fn((): unknown => ({ subject: { sha256: "s" } })),
  applyPromptStage: vi.fn(async (): Promise<unknown> => ({ event: "e2" })),
  listStageSnapshots: vi.fn((): string[] => []),
  readStageSnapshot: vi.fn((): unknown => ({ sha256: "x" })),
  editStageSnapshot: vi.fn(async (): Promise<unknown> => ({ snapshot: "saved" })),
  stageSnapshotPath: vi.fn((_ws: string, _agent: string, name: string) => "/snapshots/" + name),
  vaultStatus: vi.fn(() => ({ unlocked: true })),
  localPreviewModel: vi.fn((): string | null => null),
  streamStagePreview: vi.fn(async (res: import("node:http").ServerResponse) => { res.end("streamed"); return true as const; }),
  sessionChecks: 0,
}));
vi.mock("../../src/prompt/promptStages.js", () => ({
  promptStageHistory: deps.promptStageHistory, preparePromptStage: deps.preparePromptStage, applyPromptStage: deps.applyPromptStage,
}));
vi.mock("../../src/prompt/promptStageEdits.js", () => ({
  listStageSnapshots: deps.listStageSnapshots, readStageSnapshot: deps.readStageSnapshot,
  editStageSnapshot: deps.editStageSnapshot, stageSnapshotPath: deps.stageSnapshotPath,
}));
vi.mock("../../src/vault/vault.js", () => ({ vaultStatus: deps.vaultStatus }));
vi.mock("../../src/studio/stagePreviewStream.js", () => ({
  localPreviewModel: deps.localPreviewModel, streamStagePreview: deps.streamStagePreview,
}));
vi.mock("../../src/casebooks/traceReviewIdentity.js", () => ({
  BrowserReviewSession: class {
    constructor(_req: unknown, private readonly recheck: () => void) {}
    current() { deps.sessionChecks++; this.recheck(); return { userId: "operator" }; }
  },
}));
import { NativeAdmissionError } from "../../src/studio/nativeAdmission.js";
import { StageVaultLocked, serveStageEditor } from "../../src/studio/promptStageEditor.js";
import { TraceAccessDenied } from "../../src/watch/projectTraceGrants.js";

const SHA = "a".repeat(64), SHA2 = "b".repeat(64);
let server: Server;
let base = "";
let readOnly = false;
let checks = 0;
let scope = { agent: "agent-1", project: "support<p>", stage: "canary" };
beforeAll(async () => {
  server = createServer((req, res) => {
    serveStageEditor(req, res, "/ws", scope, "csrf\"1", () => { checks++; }, () => readOnly)
      .catch((error: Error) => { res.statusCode = 599; res.end(error.constructor.name); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(async () => { server.close(); await once(server, "close"); });
beforeEach(() => {
  vi.clearAllMocks();
  readOnly = false;
  checks = 0;
  deps.sessionChecks = 0;
  scope = { agent: "agent-1", project: "support<p>", stage: "canary" };
});

const post = async (body: unknown, type = "application/json") => {
  const res = await fetch(base + "/prompt-stages", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let json: unknown = text;
  try { json = JSON.parse(text); } catch { /* plain text body from the test server's error handler */ }
  return { status: res.status, body: json };
};

describe("GET", () => {
  it("lists history and snapshots, escapes names and offers a local preview at the current head", async () => {
    deps.promptStageHistory.mockReturnValueOnce([{ event: SHA2 }, { event: SHA }]);
    deps.listStageSnapshots.mockReturnValueOnce(["old.json", "new<&>.json"]);
    deps.localPreviewModel.mockReturnValueOnce("llama<3>");
    const res = await fetch(base + "/prompt-stages");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain('<option value="event:' + SHA + '">Current stage ' + SHA.slice(0, 12) + "</option>");
    expect(html).toContain('<option value="event:' + SHA2 + '">Stage event ' + SHA2.slice(0, 12) + "</option>");
    expect(html).toContain('<option value="new&lt;&amp;&gt;.json">new&lt;&amp;&gt;.json</option>');
    expect(html.indexOf("new&lt;&amp;&gt;.json")).toBeLessThan(html.indexOf('value="old.json"'));
    expect(html).toContain('<code id="stage-head">' + SHA + "</code>");
    expect(html).toContain('value="event:' + SHA + '"');
    expect(html).toContain('data-csrf="csrf&quot;1"');
    expect(html).toContain('value="support&lt;p&gt;"');
    expect(html).toContain("Local model <strong>llama&lt;3&gt;</strong>");
    expect(html).not.toContain("This workspace is read-only.");
    expect(deps.promptStageHistory).toHaveBeenCalledWith("/ws", expect.anything(), "agent-1", "canary");
    expect(checks).toBe(1);
  });

  it("shows an empty read-only stage without the preview and defaults to the newest snapshot", async () => {
    readOnly = true;
    deps.listStageSnapshots.mockReturnValueOnce(["only.json"]);
    deps.localPreviewModel.mockReturnValueOnce("llama");
    const html = await (await fetch(base + "/prompt-stages")).text();
    expect(html).toContain('<code id="stage-head">empty</code>');
    expect(html).toContain("This workspace is read-only.");
    expect(html).toContain('data-readonly="true"');
    expect(html).toContain('autocomplete="off" value="only.json"');
    expect(html).not.toContain("Preview the current stage locally");
    deps.listStageSnapshots.mockReturnValueOnce([]);
    readOnly = false;
    const bare = await (await fetch(base + "/prompt-stages")).text();
    expect(bare).toContain('autocomplete="off" value=""');
    expect(bare).not.toContain("Preview the current stage locally");
  });

  it("refuses an agent or stage name outside the managed pattern before reading", async () => {
    scope = { ...scope, stage: "../x" };
    expect((await fetch(base + "/prompt-stages")).status).toBe(599);
    expect(deps.promptStageHistory).not.toHaveBeenCalled();
  });
});

describe("POST", () => {
  it("refuses a non-JSON type, malformed JSON, an unknown action and an oversized body", async () => {
    expect(await post("{}", "text/plain")).toEqual({ status: 415, body: { error: "JSON is required." } });
    expect(await post("{oops")).toEqual({ status: 400, body: { error: "Invalid JSON." } });
    expect(await post({ action: "delete" })).toEqual({ status: 400, body: { error: "Invalid stage request." } });
    expect(await post({ action: "open", snapshot: "s", extra: 1 })).toEqual({ status: 400, body: { error: "Invalid stage request." } });
    const status = await new Promise<number>((done, fail) => {
      const req = request(base + "/prompt-stages", { method: "POST", headers: { "content-type": "application/json" } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end(Buffer.alloc(129 * 1024, 0x20));
    });
    expect(status).toBe(413);
    expect(deps.sessionChecks).toBe(0);
  });

  it("opens and saves a revision, rechecking the session before and after", async () => {
    expect(await post({ action: "open", snapshot: "snap.json" })).toEqual({ status: 200, body: { sha256: "x" } });
    expect(deps.readStageSnapshot).toHaveBeenCalledWith("/ws", expect.anything(), "agent-1", "canary", "snap.json");
    expect(deps.sessionChecks).toBe(2);
    const save = { action: "save", snapshot: "snap.json", parentSha256: SHA, instructions: "Be brief." };
    expect(await post(save)).toEqual({ status: 200, body: { snapshot: "saved" } });
    expect(deps.editStageSnapshot).toHaveBeenCalledWith("/ws", expect.anything(), "agent-1", "canary", save);
  });

  it("prepares a promotion of a snapshot or a rollback to an event and applies an approved subject", async () => {
    const promoted = await post({ action: "prepare", target: "snap.json", expected: null });
    expect(promoted).toEqual({ status: 200, body: { subject: { sha256: "s" }, candidate: "/snapshots/snap.json" } });
    expect(deps.preparePromptStage).toHaveBeenLastCalledWith("/ws", expect.anything(),
      { agent: "agent-1", stage: "canary", expected: null, candidate: "/snapshots/snap.json" });
    const rollback = await post({ action: "prepare", target: "event:" + SHA, expected: SHA2 });
    expect(rollback.body).toEqual({ subject: { sha256: "s" }, rollbackTo: SHA });
    expect(await post({ action: "apply", target: "event:" + SHA, expected: SHA2, subject: SHA })).toEqual({ status: 200, body: { event: "e2" } });
    expect(deps.applyPromptStage).toHaveBeenCalledWith("/ws", expect.anything(), { agent: "agent-1", stage: "canary", expected: SHA2, rollbackTo: SHA }, SHA);
    expect(await post({ action: "prepare", target: "event:nothex", expected: null })).toMatchObject({ status: 422 });
  });

  it("maps changed, unapproved and unverifiable transitions to 409, 403 and 422", async () => {
    const apply = { action: "apply", target: "snap.json", expected: null, subject: SHA };
    deps.applyPromptStage.mockRejectedValueOnce(new Error("Stage head changed."));
    expect(await post(apply)).toEqual({ status: 409, body: { error: "The selected revision or stage changed. Reopen it and preview again." } });
    deps.applyPromptStage.mockRejectedValueOnce(new Error("An independent current approval is required."));
    expect(await post(apply)).toEqual({ status: 403, body: { error: "An independent current approval of this exact stage transition is required." } });
    deps.applyPromptStage.mockRejectedValueOnce("not an error");
    expect((await post(apply)).status).toBe(422);
    deps.readStageSnapshot.mockImplementationOnce(() => { throw new Error("lint failed"); });
    expect((await post({ action: "open", snapshot: "s" })).status).toBe(422);
  });

  it("rethrows access, admission and vault refusals instead of mapping them", async () => {
    deps.readStageSnapshot.mockImplementationOnce(() => { throw new TraceAccessDenied(); });
    expect(await post({ action: "open", snapshot: "s" })).toEqual({ status: 599, body: "TraceAccessDenied" });
    deps.readStageSnapshot.mockImplementationOnce(() => { throw new NativeAdmissionError(403, "X", "no"); });
    expect(await post({ action: "open", snapshot: "s" })).toEqual({ status: 599, body: "NativeAdmissionError" });
    deps.editStageSnapshot.mockRejectedValueOnce(new StageVaultLocked());
    expect((await post({ action: "save", snapshot: "s", parentSha256: SHA, instructions: "x" })).body).toBe("StageVaultLocked");
  });

  it("refuses writes in a read-only workspace or with a locked vault, but still opens read-only", async () => {
    readOnly = true;
    expect(await post({ action: "save", snapshot: "s", parentSha256: SHA, instructions: "x" })).toEqual({ status: 599, body: "TraceAccessDenied" });
    expect(await post({ action: "open", snapshot: "s" })).toMatchObject({ status: 200 });
    expect(await post({ action: "prepare", target: "s", expected: null })).toMatchObject({ status: 200 });
    readOnly = false;
    deps.vaultStatus.mockReturnValueOnce({ unlocked: false });
    expect(await post({ action: "apply", target: "s", expected: null, subject: SHA })).toEqual({ status: 599, body: "StageVaultLocked" });
    expect(deps.editStageSnapshot).not.toHaveBeenCalled();
    expect(deps.applyPromptStage).not.toHaveBeenCalled();
  });

  it("streams a local preview of the selected event as a write", async () => {
    const stream = { action: "stream", event: SHA, prompt: "hello", maxTokens: 8 };
    expect(await post(stream)).toEqual({ status: 200, body: "streamed" });
    expect(deps.streamStagePreview).toHaveBeenCalledWith(expect.anything(), "/ws", expect.anything(), "agent-1", "canary",
      { event: SHA, prompt: "hello", maxTokens: 8 });
    expect(deps.vaultStatus).toHaveBeenCalledWith("/ws");
    expect((await post({ ...stream, maxTokens: 513 })).status).toBe(400);
  });
});
