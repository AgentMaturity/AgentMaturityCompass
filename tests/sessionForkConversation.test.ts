import { ollamaCallKey } from "../src/llm/providers/ollamaToolIdentity.js";
import { providerToolWireName } from "../src/llm/request/providerToolNames.js";
import { chatCopyFor } from "../src/setup/nativeChatCopies.js";
import { messageCounter } from "../src/session/forkWords.js";
import { paddedPng } from "./helpers/paddedPng.js";
import Database from "better-sqlite3";
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LoopInbox } from "../src/agent/inbox.js";
import { recordNativeAudioMessage } from "../src/agent/nativeAudioMessage.js";
import { recordNativeOrderedMessage } from "../src/agent/nativeOrderedMessage.js";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import { prepareRequest } from "../src/llm/request/prepareRequest.js";
import { resolveRequestSources } from "../src/llm/request/requestSources.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { forkSession, SessionResumeRefused } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { readPersonWords } from "../src/session/spill/spillInput.js";
import { extractEnvelope } from "../src/session/sessionTypes.js";
import { resolveSpillPath } from "../src/session/spill/spillStore.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { foldSurfaceEntries } from "../src/session/surfaceProjection.js";
import { sessionSpillQueryTools } from "../src/tools/builtin/sessionSpillQueryTools.js";
import { sessionSpillReadTool } from "../src/tools/builtin/sessionSpillReadTool.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { imageInput } from "./fixtures/nativeAcpImageRuntime.js";
import { audioInput } from "./fixtures/nativeSignedAudio.js";

const identity = { agentId: "default", harnessVersion: "fork-fixture", compositionDigest: sha256Hex("fork-composition"), policyDigest: sha256Hex("fork-policy") };
const claimant = { pid: process.pid, hostId: hostname(), bootId: "fork-fixture", startedAt: 1_700_000_000 };
const roots: string[] = [], services: SessionService[] = [];
type Backend = "sqlite" | "jsonl";

beforeEach(() => {
  for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-fork-conversation-fixture");
});
afterEach(() => {
  for (const service of services.splice(0)) { try { service.disposeWithoutClosing(); } catch { /* already closed */ } }
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

function workspace(backend: Backend): string {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const root = mkdtempSync(join(tmpdir(), "amc-fork-conversation-"));
  roots.push(root); initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  return root;
}
function open(root: string): SessionService {
  const service = new SessionService(root);
  services.push(service); service.open(identity); return service;
}
function fork(root: string, parentSessionId: string, options: { ai?: { provider: string; model: string }; forkTurn?: number; inheritConversation?: boolean; handoffNote?: string } = {}) {
  const result = forkSession({ workspace: root, parentSessionId, claimant, ...identity, ...options });
  services.push(result.service); return result;
}
function textTurn(service: SessionService, text: string, answer = `answer: ${text}`): void {
  service.startTurn({ trigger: "user" }); service.recordUserMessage(text); service.startStep();
  service.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: answer, stopReason: "end_turn" });
  service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
}
function toolTurn(service: SessionService, text: string, callId = "call-1", output = "original tool result"): void {
  service.startTurn({ trigger: "user" }); service.recordUserMessage(text); service.startStep();
  service.recordToolCall({ toolCallId: callId, toolName: "fs.read", args: '{ "path": "README.md" }', dispatch: "native", parentToken: null });
  service.recordToolResult({ toolCallId: callId, content: output, outcome: "OK", exitCode: 0, timedOut: false, denied: false });
  service.recordAssistantBlock({ blockIndex: 0, blockKind: "thinking", content: "recorded reasoning", stopReason: null });
  service.recordAssistantBlock({ blockIndex: 1, blockKind: "text", content: `answer: ${text}`, stopReason: "end_turn" });
  service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
}
function stored(root: string, sessionId?: string) {
  const reader = openSessionEventStore(root, undefined, { readOnly: true });
  try { return sessionId === undefined ? [...reader.readAllEvents()] : [...reader.readSessionEvents(sessionId)]; }
  finally { reader.close(); }
}
function record(root: string, sessionId: string) {
  const reader = openSessionEventStore(root, undefined, { readOnly: true });
  try { return reader.readSessionRecord(sessionId); } finally { reader.close(); }
}
function payload(root: string, event: EvidenceEvent): Buffer {
  const result = readEventPayload(root, event);
  if (result.status !== "ok") throw new Error(`Fixture payload unavailable: ${result.status}`);
  return result.bytes;
}
function surface(root: string, rows: readonly EvidenceEvent[]) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return foldSurfaceEntries(rows).map(entry => ({ role: entry.role, kind: entry.part.kind,
    bytes: payload(root, byId.get(entry.sourceEventId)!).toString("base64") }));
}
function receipts(rows: readonly EvidenceEvent[]) {
  return rows.filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json) as {
    copiedEventId?: string; forkSource?: { sessionId: string; eventId: string; eventHash: string; turn: number | null };
  }).filter(value => value.forkSource !== undefined);
}
function refusesBeforeChild(root: string, action: () => unknown): void {
  const before = stored(root), opened = vi.spyOn(SessionService.prototype, "open");
  try { expect(action).toThrow(); expect(opened).not.toHaveBeenCalled(); expect(stored(root)).toEqual(before); }
  finally { opened.mockRestore(); }
}
function twoTurns(root: string) {
  const parent = open(root); parent.recordSystemPrompt("Original parent system prompt.");
  toolTurn(parent, "  first question α\n"); textTurn(parent, "second question");
  const sessionId = parent.sessionId; parent.close({ reason: "completed" });
  return { sessionId, rows: stored(root, sessionId) };
}
function corruptRow(root: string, backend: Backend, row: EvidenceEvent): void {
  const changed = JSON.stringify({ ...JSON.parse(row.meta_json), changedAfterSigning: true });
  if (backend === "jsonl") {
    const path = join(root, ".amc", "jsonl", "events.jsonl");
    const lines = readFileSync(path, "utf8").trimEnd().split("\n").map(line => {
      const event = JSON.parse(line) as EvidenceEvent; return JSON.stringify(event.id === row.id ? { ...event, meta_json: changed } : event);
    });
    writeFileSync(path, lines.join("\n") + "\n"); return;
  }
  const db = new Database(join(root, ".amc", "evidence.sqlite"));
  try {
    for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?").run(changed, row.id);
  } finally { db.close(); }
}

describe.each(["sqlite", "jsonl"] as const)("verified conversation fork (%s)", backend => {
  test("copies exact latest sealed text/tool surface with signed provenance and preserves the parent", () => {
    const root = workspace(backend), parent = twoTurns(root), originalRecord = record(root, parent.sessionId);
    const { service: child, parent: lineage } = fork(root, parent.sessionId);
    const rows = child.readEvents(), sourceEntries = foldSurfaceEntries(parent.rows);
    expect(child.sessionId).not.toBe(parent.sessionId);
    expect(surface(root, rows)).toEqual(surface(root, parent.rows));
    expect(lineage).toMatchObject({ sessionId: parent.sessionId, forkTurn: 2 });
    expect(receipts(rows)).toHaveLength(sourceEntries.length);
    for (const receipt of receipts(rows)) {
      const source = parent.rows.find(row => row.id === receipt.forkSource!.eventId)!;
      const copied = rows.find(row => row.id === receipt.copiedEventId)!;
      expect(source).toBeDefined(); expect(copied).toBeDefined();
      expect(receipt.forkSource).toEqual({ sessionId: parent.sessionId, eventId: source.id, eventHash: source.event_hash, turn: extractEnvelope(source.meta_json)!.turn });
      expect(copied.id).not.toBe(source.id); expect(copied.payload_sha256).toBe(source.payload_sha256);
      expect(payload(root, copied)).toEqual(payload(root, source));
    }
    child.close({ reason: "completed" });
    expect(stored(root, parent.sessionId)).toEqual(parent.rows); expect(record(root, parent.sessionId)).toEqual(originalRecord);
  });

  test("selects an exact inclusive fork turn and excludes the parent's later conversation", () => {
    const root = workspace(backend), parent = twoTurns(root), firstSeal = parent.rows.find(row => row.event_type === "turn/seal")!;
    const { service: child, parent: lineage } = fork(root, parent.sessionId, { forkTurn: 1 });
    expect(surface(root, child.readEvents())).toEqual(surface(root, parent.rows.slice(0, parent.rows.indexOf(firstSeal) + 1)));
    expect(lineage).toMatchObject({ forkTurn: 1, finalEventHash: firstSeal.event_hash, seq: extractEnvelope(firstSeal.meta_json)!.seq });
    expect(JSON.parse(child.readEvents()[0]!.meta_json).parentSession).toEqual(lineage);
    expect(receipts(child.readEvents()).some(value => value.forkSource?.turn === 2)).toBe(false);
  });

  test("builds the first child request from inherited history and cold-derives the same bytes with the child's system prompt", () => {
    const root = workspace(backend), parent = twoTurns(root), child = fork(root, parent.sessionId, { forkTurn: 1 }).service;
    const system = child.recordSystemPrompt("Current child system prompt.");
    child.startTurn({ trigger: "user" }); child.recordUserMessage("child follow-up"); child.startStep();
    const before = child.readEvents(), resolved = resolveRequestSources({ workspace: root, events: before, model: "fixture", params: {},
      systemPromptEventId: system.eventId, toolSchemaEventId: null, toolSchemaSha256: null, projectionCutoffEventId: before.at(-1)!.id });
    expect(resolved.failure).toBeNull(); expect(resolved.notes).toEqual([]);
    expect(resolved.request?.system).toBe("Current child system prompt.");
    const parts = resolved.request!.messages.flatMap(message => message.parts);
    expect(parts).toContainEqual({ kind: "text", text: "  first question α\n" });
    expect(parts).toContainEqual({ kind: "tool_use", toolCallId: "call-1", toolName: "fs.read", argumentsJson: '{ "path": "README.md" }' });
    expect(parts).toContainEqual({ kind: "tool_result", toolCallId: "call-1", isError: false, text: "original tool result" });
    expect(parts).toContainEqual({ kind: "text", text: "child follow-up" });
    const prepared = prepareRequest(child, { model: "fixture", providerId: "openai", encoderId: "openai-chat", encoderVersion: 1,
      params: {}, systemPromptEventId: system.eventId, tools: null });
    child.endStep({ stopReason: "end_turn", usage: null }); child.endTurn({ reason: "complete" }); child.sealTurn(); child.close({ reason: "completed" });
    const [derived] = deriveSessionRequests({ workspace: root, sessionId: child.sessionId });
    expect(derived?.status).toBe("reconstructed"); expect(derived?.bytes).toEqual(prepared.toBytes());
  });

  test("nested forks copy each inherited part once and cite their immediate immutable parent", () => {
    const root = workspace(backend), parent = twoTurns(root), child = fork(root, parent.sessionId, { forkTurn: 1 }).service;
    textTurn(child, "child-only question"); const childId = child.sessionId; child.close({ reason: "completed" });
    const childRows = stored(root, childId), grandchild = fork(root, childId).service;
    expect(surface(root, grandchild.readEvents())).toEqual(surface(root, childRows));
    expect(receipts(grandchild.readEvents())).toHaveLength(foldSurfaceEntries(childRows).length);
    expect(receipts(grandchild.readEvents()).every(value => value.forkSource?.sessionId === childId)).toBe(true);
    expect(stored(root, childId)).toEqual(childRows); expect(stored(root, parent.sessionId)).toEqual(parent.rows);
  });

  test("rejects negative, fractional and nonexistent fork turns before creating a child", () => {
    const root = workspace(backend), parent = twoTurns(root);
    for (const forkTurn of [-1, 1.5, 3]) refusesBeforeChild(root, () => fork(root, parent.sessionId, { forkTurn }));
  });

  test("refuses a fork by a different agent before copying any parent row", () => {
    const root = workspace(backend);
    const parentSessionId = twoTurns(root).sessionId;
    const before = stored(root).length;
    for (const inheritConversation of [true, false]) {
      expect(() => forkSession({ workspace: root, parentSessionId, claimant, ...identity, agentId: "intruder", inheritConversation }))
        .toThrow(/agent recorded in session\/open/);
    }
    expect(stored(root)).toHaveLength(before);
  });

  test("refuses a missing inherited payload before creating a child", () => {
    const root = workspace(backend), parent = twoTurns(root), source = parent.rows.find(row => row.event_type === "user/message")!;
    const path = source.payload_path ?? source.canonical_payload_path;
    expect(path).toBeTruthy(); unlinkSync(join(root, path!));
    refusesBeforeChild(root, () => fork(root, parent.sessionId));
  });

  test("refuses an unverifiable parent suffix even when an earlier fork turn was requested", () => {
    const root = workspace(backend), parent = twoTurns(root);
    corruptRow(root, backend, parent.rows.find(row => row.event_type === "user/message" && extractEnvelope(row.meta_json)?.turn === 2)!);
    refusesBeforeChild(root, () => fork(root, parent.sessionId, { forkTurn: 1 }));
  });

  test("refuses an unsealed active parent turn without repairing or mutating it", () => {
    const root = workspace(backend), parent = open(root); textTurn(parent, "completed question");
    parent.startTurn({ trigger: "user" }); parent.recordUserMessage("unfinished question");
    const sessionId = parent.sessionId; parent.simulateCrash(); const before = stored(root, sessionId), lifecycle = record(root, sessionId);
    refusesBeforeChild(root, () => fork(root, sessionId));
    expect(stored(root, sessionId)).toEqual(before); expect(record(root, sessionId)).toEqual(lifecycle);
  });

  test("refuses Gemini, ordered inbox and audio dependencies before creating a child", () => {
    for (const unsupported of ["gemini", "ordered", "audio"] as const) {
      const root = workspace(backend), parent = open(root);
      parent.startTurn({ trigger: "user" }); parent.startStep();
        if (unsupported === "gemini") parent.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "original provider text", stopReason: "end_turn",
          gemini: { version: 1, responseId: "response-fixture", partIndex: 0, partJson: '{"text":"original provider text"}', headerEventId: "original-provider-header" } });
        else {
          const inbox = new LoopInbox(parent, () => {});
          if (unsupported === "ordered") {
            inbox.insert("next-turn", "", "followup", { wake: false, demotedFrom: null, parts: [{ type: "text", text: "before" }, { type: "image", image: imageInput() }] });
            recordNativeOrderedMessage(parent, inbox.claim("next-turn")[0]!);
          } else {
            inbox.insert("next-turn", "", "followup", { wake: false, demotedFrom: null, audioParts: [{ type: "audio", audio: audioInput() }] });
            recordNativeAudioMessage(parent, inbox.claim("next-turn")[0]!);
          }
        }
      parent.endStep({ stopReason: "end_turn", usage: null }); parent.endTurn({ reason: "complete" }); parent.sealTurn();
      const sessionId = parent.sessionId; parent.close({ reason: "completed" });
      refusesBeforeChild(root, () => fork(root, sessionId));
    }
  });

  const LONG = "original output, one line\n".repeat(4_000);
  function longResult(root: string) {
    const parent = open(root); toolTurn(parent, "large result", "spilled-call", LONG);
    const sessionId = parent.sessionId; parent.close({ reason: "completed" });
    const rows = stored(root, sessionId), result = rows.find(row => row.event_type === "tool/result")!;
    return { sessionId, rows, result, ref: extractSpillRef(result.meta_json)! };
  }

  test("copies a very long result as the short form that the AI saw, with a note about the whole text", async () => {
    const root = workspace(backend), parent = longResult(root);
    const { service: child } = fork(root, parent.sessionId), copied = child.readEvents().find(row => row.event_type === "tool/result")!;
    expect(copied.payload_sha256).toBe(parent.result.payload_sha256); expect(payload(root, copied)).toEqual(payload(root, parent.result));
    expect(JSON.parse(copied.meta_json).spilled).toBeNull();
    expect(child.readEvents().some(row => row.event_type === "tool/spill-commitment")).toBe(false);
    expect(receipts(child.readEvents()).find(value => value.copiedEventId === copied.id)!.forkSource)
      .toMatchObject({ eventId: parent.result.id, whole: { bytes: Buffer.byteLength(LONG), sha256: sha256Hex(LONG) } });
    expect(stored(root, parent.sessionId)).toEqual(parent.rows);

    // The short form names the kept text, so the AI of the copy may ask for it. A copy of the copy has the same answer.
    toolTurn(child, "and more"); const childId = child.sessionId; child.close({ reason: "completed" });
    const { service: second } = fork(root, childId);
    for (const sessionId of [childId, second.sessionId]) {
      const options = { workspace: root, agentId: "default", sessionId };
      const execution = (more: object) => ({ workspace: root, agentId: "default", arguments: { locator: parent.ref.locator, ...more } }) as unknown as ToolExecution;
      await expect(sessionSpillReadTool(options).body(execution({}))).rejects.toThrow("The whole text stands in the old chat.");
      for (const tool of sessionSpillQueryTools(options))
        await expect(tool.body(execution(tool.name === "session.spill_query" ? { op: "head" } : {}))).rejects.toThrow("The whole text stands in the old chat.");
      await expect(sessionSpillReadTool(options).body({ ...execution({}), arguments: { locator: "amc-spill:v2:no" } } as ToolExecution)).rejects.toThrow("No tool/spill-commitment");
    }
    const old = { workspace: root, agentId: "default", sessionId: parent.sessionId };
    expect((await sessionSpillReadTool(old).body({ workspace: root, agentId: "default", arguments: { locator: parent.ref.locator } } as unknown as ToolExecution)).ok).toBe(true);
  });

  test("refuses a long result whose kept text was changed. Without the kept text the short form is still copied", () => {
    const root = workspace(backend), parent = longResult(root), path = resolveSpillPath(root, parent.ref.locator!)!;
    const kept = readFileSync(path), changed = Buffer.from(kept); changed[changed.length - 1] = changed.at(-1)! ^ 1;
    chmodSync(path, 0o600); writeFileSync(path, changed);
    refusesBeforeChild(root, () => fork(root, parent.sessionId));
    unlinkSync(path);
    expect(fork(root, parent.sessionId).service.readEvents().some(row => row.event_type === "tool/result")).toBe(true);
  });

  test("refuses unresolved tool calls and orphan results before creating a child", () => {
    for (const unmatched of ["call", "result"] as const) {
      const root = workspace(backend), parent = open(root); parent.startTurn({ trigger: "user" }); parent.startStep();
      if (unmatched === "call") parent.recordToolCall({ toolCallId: "unmatched", toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
      else parent.recordToolResult({ toolCallId: "unmatched", content: "orphan", outcome: "OK", exitCode: 0, timedOut: false, denied: false });
      parent.endStep({ stopReason: "end_turn", usage: null }); parent.endTurn({ reason: "complete" }); parent.sealTurn();
      const sessionId = parent.sessionId; parent.close({ reason: "completed" });
      refusesBeforeChild(root, () => fork(root, sessionId));
    }
  });

  test("preserves explicit lineage-only forking without inherited conversation", () => {
    const root = workspace(backend), parent = twoTurns(root), child = fork(root, parent.sessionId, { inheritConversation: false }).service;
    expect(child.sessionId).not.toBe(parent.sessionId); expect(child.projectHistory()).toEqual([]); expect(receipts(child.readEvents())).toEqual([]);
    expect(JSON.parse(child.readEvents()[0]!.meta_json).parentSession.sessionId).toBe(parent.sessionId);
    expect(stored(root, parent.sessionId)).toEqual(parent.rows);
  });

  test("copies inline original image bytes and signed attachment metadata without a text conversion", () => {
    const root = workspace(backend), parent = open(root), image = imageInput();
    parent.startTurn({ trigger: "user" }); parent.recordUserMessage("inspect original image");
    parent.recordUserAttachment({ filename: image.filename, content: image.bytes, kind: "image", mimeType: image.mediaType });
    parent.endTurn({ reason: "complete" }); parent.sealTurn(); const sessionId = parent.sessionId; parent.close({ reason: "completed" });
    const child = fork(root, sessionId).service, attachment = child.readEvents().find(row => row.event_type === "user/attachment")!;
    expect(attachment).toBeDefined(); expect(payload(root, attachment)).toEqual(image.bytes);
    expect(JSON.parse(attachment.meta_json)).toMatchObject({ filename: image.filename, mimeType: image.mediaType, bytes: image.bytes.length });
    expect(foldSurfaceEntries(child.readEvents()).find(entry => entry.sourceEventId === attachment.id)?.part.kind).toBe("image");
  });
});

describe("a conversation fork keeps the controls resume enforces (secsweep 2026-10-31)", () => {
  test.each(["sqlite", "jsonl"] as const)("a long message goes into the copy word for word, under a name of its own (%s)", backend => {
    const root = workspace(backend), parent = open(root), words = `${"A line that stands far above one signed row. ".repeat(4500)}The end.`;
    parent.recordSystemPrompt("Answer in one line."); textTurn(parent, words, "Read."); parent.close({ reason: "completed" });
    const child = fork(root, parent.sessionId, { inheritConversation: true });
    const rows = stored(root, child.service.sessionId), long = rows.find(row => row.event_type === "user/message")!;
    expect(readPersonWords(root, long, rows)).toEqual({ status: "ok", bytes: Buffer.from(words) });
    expect(extractSpillRef(long.meta_json)!.locator).not.toBe(extractSpillRef(stored(root, parent.sessionId).find(row => row.event_type === "user/message")!.meta_json)!.locator);
  });
  test("a session a policy hook stopped cannot be continued by forking its conversation; a lineage-only fork still can", () => {
    const root = workspace("sqlite"), parent = open(root);
    textTurn(parent, "first");
    parent.startTurn({ trigger: "user" }); parent.recordUserMessage("stopped"); parent.startStep();
    parent.endStep({ stopReason: "end_turn", usage: null });
    parent.endTurn({ reason: "cancelled", cause: { kind: "hook", reason: "policy stop" } }); parent.sealTurn();
    parent.close({ reason: "completed" });
    let refusal: unknown;
    try { fork(root, parent.sessionId); } catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(SessionResumeRefused);
    expect((refusal as SessionResumeRefused).code).toBe("STOP_CONTROL");
    expect(() => fork(root, parent.sessionId, { inheritConversation: false })).not.toThrow();
    // HL-22: a lineage-only fork that starts from a handoff note carries the parent's work on, so it is refused the same way.
    let noted: unknown;
    try { fork(root, parent.sessionId, { inheritConversation: false, handoffNote: "carry on" }); } catch (error) { noted = error; }
    expect((noted as SessionResumeRefused).code).toBe("STOP_CONTROL");
  });

  test("a handoff note from a parent whose writer is still live is refused as resume refuses it (HL-22)", () => {
    const root = workspace("sqlite"), parent = open(root);
    textTurn(parent, "still running");
    let refusal: unknown;
    try { fork(root, parent.sessionId, { inheritConversation: false, handoffNote: "carry on" }); } catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(SessionResumeRefused);
    expect((refusal as SessionResumeRefused).code).toBe("LIVE_WRITER");
  });
});

const ai = { provider: "ollama", model: "fixture" };
const ollama = { model: ai.model, providerId: ai.provider, encoderId: "ollama-chat", encoderVersion: 1, params: { max_tokens: 64 } } as const;
const otherAis = [{ ...ai, model: "other" }, { ...ai, provider: "openai" }];
const wireName = providerToolWireName("fs.read");
function ollamaParent(root: string, offered = "fs.read"): SessionService {
  const parent = open(root), system = parent.recordSystemPrompt("Read a file.");
  parent.startTurn({ trigger: "user" });
  parent.recordUserMessage("Read the notes");
  parent.startStep();
  const request = prepareRequest(parent, { ...ollama, systemPromptEventId: system.eventId,
    tools: [{ name: offered, description: "Read", parameters: { type: "object", properties: {} } }] });
  const toolCallId = ollamaCallKey({ stream: "00000000-0000-4000-8000-000000000001", ordinal: 0, wireId: null, wireIndex: null, wireType: null });
  parent.recordToolCall({ toolCallId, toolName: "fs.read", dispatch: "native", parentToken: null, args: "{}",
    providerName: { version: 1, wireName, headerEventId: request.headerEventId, encoderId: ollama.encoderId, encoderVersion: 1 } });
  parent.recordToolResult({ toolCallId, outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "done" });
  parent.endStep({ stopReason: "end_turn", usage: null });
  parent.endTurn({ reason: "complete" });
  parent.sealTurn();
  parent.close({ reason: "completed" });
  return parent;
}

test("both generations of an Ollama copy reconstruct their first request with the immediate source of the call", () => {
  const root = workspace("sqlite");
  let parent = ollamaParent(root);
  expect(chatCopyFor(root, parent.sessionId, { ...ai, tools: "workspace", written: true })).toBe("whole");
  for (let generation = 1; generation <= 2; generation++) {
    const source = stored(root, parent.sessionId).find(row => row.event_type === "tool/call")!;
    const child = fork(root, parent.sessionId, { ai }).service;
    const events = child.readEvents(), call = events.find(row => row.event_type === "tool/call")!;
    expect(JSON.parse(call.meta_json)).not.toHaveProperty("providerName");
    expect(receipts(events)).toContainEqual(expect.objectContaining({
      copiedEventId: call.id, copiedCall: { encoderId: "ollama-chat", encoderVersion: 1, model: ai.model, wireName },
      forkSource: expect.objectContaining({ sessionId: parent.sessionId, eventId: source.id, eventHash: source.event_hash })
    }));
    const system = child.recordSystemPrompt("Keep reading");
    child.startTurn({ trigger: "user" });
    child.recordUserMessage("Next");
    child.startStep();
    const tools = generation === 1 ? null : [{ name: "fs.read", modelAlias: "read_again", description: "Read", parameters: { type: "object" } }];
    const prepared = prepareRequest(child, { ...ollama, systemPromptEventId: system.eventId, tools });
    const body = JSON.parse(prepared.toBytes().toString());
    expect(body.messages).toContainEqual(expect.objectContaining({ tool_calls: [{ function: { name: wireName, arguments: {} } }] }));
    expect(body.messages).toContainEqual(expect.objectContaining({ role: "tool", tool_name: wireName }));
    if (tools) expect(body.tools).toMatchObject([{ function: { name: "read_again" } }]);
    child.endStep({ stopReason: "end_turn", usage: null });
    child.endTurn({ reason: "complete" });
    child.sealTurn();
    child.close({ reason: "completed" });
    const [derived] = deriveSessionRequests({ workspace: root, sessionId: child.sessionId });
    expect(derived?.status).toBe("reconstructed");
    expect(derived?.bytes).toEqual(prepared.toBytes());
    parent = child;
  }
});

test.each(otherAis)("the words alone can go on with $provider $model after an Ollama call", next => {
  const root = workspace("sqlite"), parent = ollamaParent(root);
  expect(chatCopyFor(root, parent.sessionId, { ...next, tools: "workspace", written: true })).toBe("written");
  refusesBeforeChild(root, () => fork(root, parent.sessionId, { ai: next }));
});

test("a call absent from the tools offered to Ollama stops the copy before it starts", () => {
  const root = workspace("sqlite"), parent = ollamaParent(root, "fs.write");
  refusesBeforeChild(root, () => fork(root, parent.sessionId, { ai }));
});

test.each(["copiedCall", "forkSource", "model"])("the next request refuses inconsistent %s evidence for a copied call", field => {
  const root = workspace("sqlite"), parent = ollamaParent(root), child = fork(root, parent.sessionId, { ai }).service;
  const system = child.recordSystemPrompt("Continue");
  child.startTurn({ trigger: "user" });
  child.recordUserMessage("Next");
  child.startStep();
  const events = child.readEvents().map(row => {
    const meta = JSON.parse(row.meta_json) as { copiedCall?: { model: string }; forkSource?: object };
    if (!meta.copiedCall) return row;
    const edit = field === "model" ? { copiedCall: { ...meta.copiedCall, model: "another" } } : { [field]: undefined };
    return { ...row, meta_json: JSON.stringify({ ...meta, ...edit }) };
  });
  const result = resolveRequestSources({ workspace: root, events, model: ai.model, params: {}, systemPromptEventId: system.eventId,
    toolSchemaEventId: null, toolSchemaSha256: null, projectionCutoffEventId: events.at(-1)!.id });
  expect(result.failure?.kind).toBe("evidence-inconsistent");
});

function pictured(root: string, inbox: boolean, answer: boolean, large = false): SessionService {
  const parent = open(root), system = parent.recordSystemPrompt("Look at each picture.");
  const image = imageInput(), bytes = large ? paddedPng(image.bytes, 200_000, index => index * 7919 + (index >> 8)) : image.bytes;
  parent.startTurn({ trigger: "user" });
  if (inbox) {
    const sent = new LoopInbox(parent, () => {});
    sent.insert("next-turn", "", "followup", { wake: false, demotedFrom: null,
      parts: [{ type: "text", text: "Look." }, { type: "image", image }, { type: "image", image: { ...image, filename: "two.png" } }] });
    recordNativeOrderedMessage(parent, sent.claim("next-turn")[0]!);
  } else {
    parent.recordUserAttachment({ filename: image.filename, kind: "image", mimeType: image.mediaType, content: bytes });
  }
  if (answer) {
    parent.startStep();
    prepareRequest(parent, { ...ollama, systemPromptEventId: system.eventId, tools: null });
    parent.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "A dot.", stopReason: "end_turn" });
    parent.endStep({ stopReason: "end_turn", usage: null });
  }
  parent.endTurn({ reason: "complete" });
  parent.sealTurn();
  parent.close({ reason: "completed" });
  return parent;
}

test("two pictures and their question keep one number even in the next copy", () => {
  const root = workspace("sqlite"), parent = pictured(root, true, true);
  expect(chatCopyFor(root, parent.sessionId, { ...ai, tools: "workspace", written: true })).toBe("whole");
  for (const next of otherAis) {
    expect(chatCopyFor(root, parent.sessionId, { ...next, tools: "workspace", written: true })).toBe("written");
    refusesBeforeChild(root, () => fork(root, parent.sessionId, { ai: next }));
  }
  const child = fork(root, parent.sessionId, { ai }).service;
  child.startTurn({ trigger: "user" });
  const image = imageInput();
  child.recordUserAttachment({ filename: image.filename, kind: "image", mimeType: image.mediaType, content: image.bytes });
  child.endTurn({ reason: "complete" });
  child.sealTurn();
  child.close({ reason: "completed" });
  refusesBeforeChild(root, () => fork(root, child.sessionId, { ai }));
  const copy = fork(root, child.sessionId).service;
  const questions = copy.readEvents().filter(row => ["user/message", "user/attachment"].includes(row.event_type));
  expect(questions.map(messageCounter())).toEqual([1, null, null, 2]);
  expect(questions.slice(1).map(row => payload(root, row))).toEqual([image.bytes, image.bytes, image.bytes]);
});

test.each([
  [true, false, true, false], [true, true, false, true], [false, false, true, false],
  [false, true, true, true], [false, false, false, true]
] as const)("picture from inbox %s, answered %s and destination named %s", (inbox, answered, named, allowed) => {
  const root = workspace("sqlite"), parent = pictured(root, inbox, answered);
  const copy = () => fork(root, parent.sessionId, named ? { ai } : {});
  if (!allowed) return refusesBeforeChild(root, copy);
  const attachments = copy().service.readEvents().filter(row => row.event_type === "user/attachment");
  expect(attachments).toHaveLength(inbox ? 2 : 1);
  expect(payload(root, attachments[0]!)).toEqual(imageInput().bytes);
});

test("a picture copied from the store keeps every byte and a missing picture stops a new copy", () => {
  const root = workspace("sqlite"), parent = pictured(root, false, false, true);
  const source = stored(root, parent.sessionId).find(row => row.event_type === "user/attachment")!;
  const child = fork(root, parent.sessionId).service, rows = child.readEvents();
  const copied = rows.find(row => row.event_type === "user/attachment")!;
  const bytes = paddedPng(imageInput().bytes, 200_000, index => index * 7919 + (index >> 8));
  expect(readPersonWords(root, copied, rows)).toEqual({ status: "ok", bytes });
  unlinkSync(resolveSpillPath(root, extractSpillRef(source.meta_json)!.locator!)!);
  refusesBeforeChild(root, () => fork(root, parent.sessionId));
});
