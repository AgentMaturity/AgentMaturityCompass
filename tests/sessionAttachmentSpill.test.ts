/**
 * AUTHORED IN-SESSION. A user attachment above `retention.maxPayloadBytesPerEvent` is retained through the
 * encrypted spill store behind a signed commitment row, and every reader that hands its bytes to a model or a
 * client resolves and re-verifies them. Scripted HTTP only; no live provider is probed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderVerifyReport, verifyAgentRun, verifyAgentRuns } from "../src/agent/runReport.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { addUser, createSession, initUsersConfig, listUsers } from "../src/auth/authApi.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import type { SessionStoreAppendInput, SessionStoreAppendResult } from "../src/persistence/sessionEventStore.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { loadBoundedSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { publishSessionQuarantine } from "../src/session/sessionOrphanRepair.js";
import { extractEnvelope } from "../src/session/sessionTypes.js";
import { SessionSpillCapError, sessionPayloadCap, sessionSpillCap } from "../src/session/sessionPayloadCap.js";
import { decodeSpilledInputDescriptor, resolveSpilledInputPayload, SPILL_COMMITMENT_EVENT_TYPE, SPILL_SUBJECT_META_KEY,
  SpilledInputRetentionError } from "../src/session/spill/spillInput.js";
import { extractSpillRef, SPILL_META_KEY } from "../src/session/spill/spillTypes.js";
import { resolveSpillPath, restoreSpillObject, spillRoot } from "../src/session/spill/spillStore.js";
import { retrieveSpilledContent, verifySpilledContent } from "../src/session/spill/spillEvidence.js";
import { eraseSessionSpills, exportSessionSpills, inventorySessionSpills } from "../src/session/spill/spillLifecycle.js";
import { projectAcpAttachment } from "../src/acp/acpImageHistory.js";
import { projectSessionUpdates } from "../src/acp/acpProjection.js";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime, type LlmCallSpec } from "../src/llm/adapter/llmRuntime.js";
import { anthropicAdapter } from "../src/llm/providers/anthropicAdapter.js";
import type { HttpRequest, HttpResponse } from "../src/llm/adapter/transport.js";
import { lockVault } from "../src/vault/vault.js";
import { eraseSubjectRequest, openSubjectRequest, requestSubjectErasureApproval, reviewSubjectRequest } from "../src/vault/dsarWorkflow.js";
import { appendDsarWorkflowStep, readDsarWorkflowSteps } from "../src/vault/dsarWorkflowRecords.js";
import * as operatorContext from "../src/vault/operatorContext.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { EvidenceEvent } from "../src/types.js";
import { wavBytes } from "./fixtures/nativeSignedAudio.js";
import { initProcessorRegistry } from "../src/dataflow/processorRegistry.js";
import { redactingSessionFor } from "../src/dataflow/redactingSession.js";
import { RedactionRefused } from "../src/dataflow/tokenizer.js";
import { paddedPng } from "./helpers/paddedPng.js";
import { pinnedTrust } from "./helpers/trustContext.js";
import { captureValidationEvidenceKeys } from "../src/compliance/validationEvidenceKeys.js";
import { collectValidationSessions } from "../src/compliance/validationSessions.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=", "base64");
const PASSPHRASE = "disposable-attachment-spill-fixture-passphrase";
const roots: string[] = [], writers = new Set<SessionService>(), credentials: LocalCredentialsService[] = [];
afterEach(async () => {
  for (const writer of writers) writer.disposeWithoutClosing();
  writers.clear();
  for (const store of credentials.splice(0)) await store.close();
  for (const root of roots.splice(0)) { try { lockVault(root); } catch { /* no vault */ } rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

/** A well-formed PNG padded inside its container with a deterministic non-repeating body, sized exactly as asked. */
function png(bytes: number): Buffer { return paddedPng(PNG, bytes, i => i * 7919 + (i >> 8)); }
type Admission = (input: SessionStoreAppendInput, commit: () => SessionStoreAppendResult) => SessionStoreAppendResult;
function opened(options: { provision?: boolean; admission?: Admission; backend?: "sqlite" | "jsonl" } = {}) {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
  if (options.backend !== undefined) vi.stubEnv("AMC_SESSION_STORE", options.backend);
  const root = mkdtempSync(join(tmpdir(), "amc-attachment-spill-")); roots.push(root);
  initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  const inner = openSessionEventStore(root);
  const store = options.admission ? new Proxy(inner, {
    get(target, key) {
      if (key === "appendSessionEvent") return (input: SessionStoreAppendInput) => options.admission!(input, () => target.appendSessionEvent(input));
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    }
  }) : inner;
  const writer = new SessionService(root, store); writers.add(writer);
  writer.open({ agentId: "default", harnessVersion: "spill-fixture", compositionDigest: "spill-fixture", policyDigest: "spill-fixture" });
  // The ordinary system-prompt blob provisions the workspace key; spill never provisions one.
  const system = options.provision === false ? null : writer.recordSystemPrompt("Describe the attached bytes.");
  writer.startTurn({ trigger: "user" }); writer.startStep();
  if (options.provision !== false) writer.recordUserMessage("Look at this.");
  return { root, writer, system: system!, cap: sessionPayloadCap(root) };
}
function objectFiles(root: string): string[] {
  if (!existsSync(root) || !lstatSync(root).isDirectory()) return [];
  return readdirSync(root).flatMap(name => { const path = join(root, name); return lstatSync(path).isDirectory() ? objectFiles(path) : [path]; }).sort();
}
function coldRows(root: string, sessionId: string): EvidenceEvent[] {
  const reader = openSessionEventStore(root, undefined, { readOnly: true });
  try { return [...reader.readSessionEvents(sessionId)]; } finally { reader.close(); }
}
function attachmentRows(events: readonly EvidenceEvent[]) {
  const commitment = events.find(row => row.event_type === SPILL_COMMITMENT_EVENT_TYPE)!;
  const attachment = events.find(row => row.event_type === "user/attachment")!;
  return { commitment, attachment };
}
function sseResponse(): HttpResponse {
  const frames = [
    { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "spill fixture response" } },
    { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, { type: "message_stop" }
  ];
  const bytes = Buffer.from(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""));
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: (async function* () { yield bytes; })() };
}
async function drain(stream: AsyncIterable<unknown>) { for await (const _ of stream) { /* consume */ } }
async function recordedSpillRequest(backend?: "sqlite" | "jsonl", attachmentCount = 1, requestBeforeLast = false) {
  const { root, writer, cap, system } = opened({ backend });
  const store = new LocalCredentialsService({ env: {}, homeDir: join(root, "empty-credentials"), projectDir: null, includeDotenv: false, watch: false });
  credentials.push(store);
  const registry = new AdapterRegistry();
  registry.register({ providerId: "spill-fixture", adapter: anthropicAdapter, baseUrl: "https://spill.invalid", credentialRef: null, models: ["fixture-model"] });
  const runtime = new LlmRuntime({ session: writer, credentials: store, registry, transport: async () => sseResponse() });
  const finishTurn = async () => {
    await drain(runtime.prepare({ providerId: "spill-fixture", model: "fixture-model", params: { stream: true, max_tokens: 64 }, systemPromptEventId: system.eventId, tools: null }).stream());
    writer.endStep({ stopReason: "complete", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
  };
  for (let index = 0; index < attachmentCount; index++) {
    if (requestBeforeLast && index === attachmentCount - 1) {
      await finishTurn();
      writer.startTurn({ trigger: "user" }); writer.startStep(); writer.recordUserMessage("Then look at both attachments.");
    }
    writer.recordUserAttachment({ filename: `large-${index}.png`, content: png(cap + 1 + index), mimeType: "image/png", kind: "image" });
  }
  await finishTurn();
  writer.close({ reason: "fixture-completed" }); writers.delete(writer);
  const sessionId = writer.sessionId, events = coldRows(root, sessionId);
  const { commitment, attachment } = attachmentRows(events);
  const ref = extractSpillRef(attachment.meta_json)!;
  const path = resolveSpillPath(root, ref.locator!)!, encoded = readFileSync(path);
  return { root, cap, sessionId, events, commitment, attachment, ref, path, encoded };
}

function approveRecordedSpill(fixture: Awaited<ReturnType<typeof recordedSpillRequest>>, extra: readonly EvidenceEvent[] = []) {
  const { root: workspace, sessionId, commitment, attachment } = fixture;
  const identifiers = ["synthetic-spilled-attachment-subject"];
  const { requestId } = openSubjectRequest(workspace, "erasure", identifiers);
  // Binary attachment content is outside the text-search surface. This fixture gives the real signed
  // review, approval, executor and lifecycle writer both exact references as the operator's selected hits.
  appendDsarWorkflowStep(workspace, requestId, readDsarWorkflowSteps(workspace, requestId), { action: "search", complete: true, omissions: [],
    coverageFailures: [], contentOmissions: [], hits: [commitment, attachment, ...extra].map(row => ({ sessionId, eventId: row.id,
      eventHash: row.event_hash, field: "spill", identifierIndex: 0, matchKind: "exact", wholeField: true })) });
  reviewSubjectRequest(workspace, requestId, []);
  const existing = existsSync(join(workspace, "requester.session")) ? listUsers(workspace) : [];
  const owner = existing.find(user => user.username === "spill-requester")
    ?? initUsersConfig({ workspace, username: "spill-requester", password: "test-spill-requester-password" }).owner;
  const tokenFile = join(workspace, "requester.session");
  writeFileSync(tokenFile, createSession({ workspace, user: owner }).token, { mode: 0o600 });
  const { approval } = requestSubjectErasureApproval(workspace, requestId, "default", tokenFile);
  if (!approval) throw new Error("Fixture approval was not created.");
  for (const username of ["reviewer-one", "reviewer-two"]) {
    const user = existing.find(user => user.username === username)
      ?? addUser({ workspace, username, roles: ["APPROVER"], password: "test-spill-reviewer-password" });
    decideApprovalForIntent({ workspace, agentId: "default", approvalId: approval.approvalId, decision: "APPROVED", mode: "EXECUTE",
      reason: "Reviewed attachment reference", username: user.username, userId: user.userId, userRoles: user.roles,
      reviewerAuthentication: "authenticated", expectedRequestDigestSha256: approval.requestBindingDigest });
  }
  return requestId;
}

function eraseRecordedSpill(fixture: Awaited<ReturnType<typeof recordedSpillRequest>>, extra: readonly EvidenceEvent[] = []): string {
  const operator = vi.spyOn(operatorContext, "interactiveOperator").mockReturnValue({ ok: true });
  try {
    const requestId = approveRecordedSpill(fixture, extra);
    expect(eraseSubjectRequest(fixture.root, requestId).erasure?.entries).toMatchObject(
      [fixture.commitment, fixture.attachment, ...extra].map(row => ({ eventId: row.id, status: "removed" })));
    return requestId;
  } finally { operator.mockRestore(); }
}

async function verifyFixtureCli(workspace: string, sessionId: string, fingerprint: string | undefined, acceptErasure = false,
  flags: readonly string[] = []) {
  const { registerAgentCommands } = await import("../src/cli-agent-commands.js");
  const output: string[] = [], errors: string[] = [];
  let failed = false;
  const program = new Command().exitOverride();
  registerAgentCommands(program, { log: line => output.push(line), error: line => errors.push(line), fail: () => { failed = true; } });
  const previousDirectory = process.cwd(), previousExitCode = process.exitCode;
  try {
    process.chdir(workspace);
    process.exitCode = undefined;
    await program.parseAsync(["agent-loop", "verify", sessionId, ...(fingerprint ? ["--expect-monitor", fingerprint] : []), "--json",
      ...(acceptErasure ? ["--accept-erasure"] : []), ...flags], { from: "user" });
    return { exitCode: failed ? 1 : Number(process.exitCode ?? 0), report: JSON.parse(output.join("\n")) as unknown, errors };
  } finally {
    process.exitCode = previousExitCode;
    process.chdir(previousDirectory);
  }
}

function dropTriggers(db: Database.Database) {
  for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
}

describe("user attachments above the per-event cap are retained through the signed spill store", () => {
  test("a signed commitment row is durable before any object exists; the attachment row carries a descriptor and the same reference", () => {
    const phases: string[] = [];
    let root = "";
    const h = opened({ admission: (input, commit) => {
      if (input.eventType === SPILL_COMMITMENT_EVENT_TYPE) {
        phases.push("commitment-admission");
        expect(input.payload).toBeUndefined();
        expect(extractEnvelope(JSON.stringify(input.meta))?.surface).toEqual({ op: "none" });
        expect((input.meta as Record<string, unknown>)[SPILL_SUBJECT_META_KEY]).toBe("user/attachment");
        expect(objectFiles(spillRoot(root))).toEqual([]);
        const ref = extractSpillRef(JSON.stringify(input.meta));
        expect(ref?.locator).toMatch(/^amc-spill:v2:/);
        expect(existsSync(resolveSpillPath(root, ref!.locator!)!)).toBe(false);
        const written = commit();
        expect(objectFiles(spillRoot(root))).toEqual([]);
        phases.push("commitment-durable");
        return written;
      }
      if (input.eventType === "user/attachment") {
        phases.push("attachment-admission");
        expect(objectFiles(spillRoot(root))).toHaveLength(1);
      }
      return commit();
    } });
    root = h.root;
    const original = png(h.cap + 1);
    const before = h.writer.readEvents().length;
    const ref = h.writer.recordUserAttachment({ filename: "large.png", content: original, mimeType: "image/png", kind: "image" });
    expect(phases).toEqual(["commitment-admission", "commitment-durable", "attachment-admission"]);
    const events = h.writer.readEvents();
    expect(events).toHaveLength(before + 2);
    const { commitment, attachment } = attachmentRows(events);
    expect(attachment.id).toBe(ref.eventId);
    expect(events.indexOf(commitment)).toBe(events.indexOf(attachment) - 1);
    const spilled = extractSpillRef(attachment.meta_json)!;
    expect(spilled).toEqual(extractSpillRef(commitment.meta_json));
    expect(spilled).toMatchObject({ v: 2, contentSha256: sha256Hex(original), bytes: original.length, maxInlineBytes: h.cap, unretrievable: null });
    const meta = JSON.parse(attachment.meta_json) as Record<string, unknown>;
    expect(meta).toMatchObject({ filename: "large.png", mimeType: "image/png", bytes: original.length });
    const payload = readEventPayload(h.root, attachment);
    expect(payload.status).toBe("ok");
    const descriptor = decodeSpilledInputDescriptor((payload as { bytes: Buffer }).bytes)!;
    expect(descriptor).toEqual({ format: "amc-spilled-input@1", contentSha256: spilled.contentSha256, bytes: original.length, locator: spilled.locator });
    expect((payload as { bytes: Buffer }).bytes.length).toBeLessThanOrEqual(h.cap);
    expect(spilled.previewBytes).toBe((payload as { bytes: Buffer }).bytes.length);
    // The on-disk object is ciphertext, and both rows resolve to the original bytes.
    const encoded = readFileSync(resolveSpillPath(h.root, spilled.locator!)!);
    expect(encoded.includes(original.subarray(64, 128))).toBe(false);
    expect(retrieveSpilledContent(h.root, attachment)).toEqual(original);
    expect(retrieveSpilledContent(h.root, commitment)).toEqual(original);
    expect(resolveSpilledInputPayload({ workspace: h.root, event: attachment, payload: (payload as { bytes: Buffer }).bytes, events }))
      .toMatchObject({ status: "ok", commitmentEventId: commitment.id });
    expect(verifySpilledContent(h.root, events)).toMatchObject({ ok: true, checked: 2, errors: [] });
    // Exactly at the cap is still one inline signed row with no spill reference.
    const fits = h.writer.recordUserAttachment({ filename: "fits.png", content: png(h.cap), mimeType: "image/png", kind: "image" });
    const inline = h.writer.readEvents().find(row => row.id === fits.eventId)!;
    expect(extractSpillRef(inline.meta_json)).toBeNull();
    expect(JSON.parse(inline.meta_json)).not.toHaveProperty(SPILL_META_KEY);
    expect(h.writer.readEvents()).toHaveLength(before + 3);
  });

  test("the live request carries the original bytes and a fresh process derives identical request bytes from the spilled row", async () => {
    const h = opened();
    const original = png(3 * h.cap + 17);
    h.writer.recordUserAttachment({ filename: "large.png", content: original, mimeType: "image/png", kind: "image" });
    const store = new LocalCredentialsService({ env: {}, homeDir: join(h.root, "empty-credentials"), projectDir: null, includeDotenv: false, watch: false });
    credentials.push(store);
    const registry = new AdapterRegistry();
    registry.register({ providerId: "spill-fixture", adapter: anthropicAdapter, baseUrl: "https://spill.invalid", credentialRef: null, models: ["fixture-model"] });
    const sent: HttpRequest[] = [];
    const runtime = new LlmRuntime({ session: h.writer, credentials: store, registry, transport: async request => {
      sent.push({ ...request, body: Buffer.from(request.body), headers: { ...request.headers } }); return sseResponse();
    } });
    const spec: LlmCallSpec = { providerId: "spill-fixture", model: "fixture-model", params: { stream: true, max_tokens: 64 }, systemPromptEventId: h.system.eventId, tools: null };
    const call = runtime.prepare(spec); await drain(call.stream());
    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0]!.body.toString("utf8"));
    const image = body.messages.flatMap((m: { content: { type: string }[] }) => m.content).find((p: { type: string }) => p.type === "image");
    expect(Buffer.from(image.source.data, "base64")).toEqual(original);
    const header = h.writer.readEvents().find(row => row.event_type === "request/header")!;
    const { commitment, attachment } = attachmentRows(h.writer.readEvents());
    const sourceIds = (JSON.parse(header.meta_json) as { sourceEventIds: string[] }).sourceEventIds;
    expect(sourceIds).toContain(attachment.id); expect(sourceIds).toContain(commitment.id);
    h.writer.endStep({ stopReason: "complete", usage: null }); h.writer.endTurn({ reason: "complete" }); h.writer.sealTurn();
    h.writer.close({ reason: "fixture-completed" }); writers.delete(h.writer);
    const result = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/nativeSignedImageCold.ts", import.meta.url)), h.root, h.writer.sessionId],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, AMC_VAULT_PASSPHRASE: PASSPHRASE } });
    expect(result.error).toBeUndefined(); expect(result.status, result.stderr).toBe(0);
    const rows = JSON.parse(result.stdout) as { status: string; bytes: string | null; recordedDigest: string; derivedDigest: string | null; detail: string | null }[];
    expect(rows).toHaveLength(1);
    expect(rows[0], rows[0]!.detail ?? "no detail").toMatchObject({ status: "reconstructed", bytes: sent[0]!.body.toString("base64"), recordedDigest: sha256Hex(sent[0]!.body), derivedDigest: call.requestDigest });
  });

  test("a text attachment above the cap is retained through spill and replays as its original text", () => {
    const h = opened();
    const text = Buffer.from(Array.from({ length: h.cap + 512 }, (_, i) => String.fromCharCode(0x61 + (i * 7) % 26)).join(""), "utf8");
    const recorded = h.writer.recordUserAttachment({ filename: "notes.txt", content: text, mimeType: "text/plain", kind: "text" });
    const events = h.writer.readEvents();
    const { commitment, attachment } = attachmentRows(events);
    expect(attachment.id).toBe(recorded.eventId);
    expect(events.indexOf(commitment)).toBeLessThan(events.indexOf(attachment));
    expect(extractSpillRef(attachment.meta_json)).toMatchObject({ bytes: text.byteLength, contentSha256: sha256Hex(text), maxInlineBytes: h.cap });
    const payload = readEventPayload(h.root, attachment);
    expect(payload.status).toBe("ok");
    expect(decodeSpilledInputDescriptor((payload as { bytes: Buffer }).bytes)).toMatchObject({ contentSha256: sha256Hex(text), bytes: text.byteLength });
    const resolved = resolveSpilledInputPayload({ workspace: h.root, event: attachment, payload: (payload as { bytes: Buffer }).bytes, events });
    expect(resolved.status).toBe("ok");
    expect((resolved as { bytes: Buffer }).bytes.equals(text)).toBe(true);
    expect((resolved as { commitmentEventId: string | null }).commitmentEventId).toBe(commitment.id);
    expect(projectAcpAttachment(h.root, attachment, events)).toEqual({ sessionUpdate: "user_message_chunk", content: { type: "text", text: text.toString("utf8") } });
  });

  test("ACP history projection resolves the spilled attachment and refuses a modified, missing or uncommitted object", () => {
    const h = opened();
    const original = png(h.cap + 4096);
    h.writer.recordUserAttachment({ filename: "large.png", content: original, mimeType: "image/png", kind: "image" });
    const events = h.writer.readEvents();
    const { commitment, attachment } = attachmentRows(events);
    const update = projectAcpAttachment(h.root, attachment, events);
    expect(update).toEqual({ sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: "image/png", data: original.toString("base64") } });
    const projected = projectSessionUpdates(h.root, events, 0, { includeUser: true });
    expect(projected.updates.some(item => (item.content as { data?: string } | undefined)?.data === original.toString("base64"))).toBe(true);
    // Read-side ordering: a spilled attachment whose commitment row is absent from the supplied history is refused.
    const withoutCommitment = events.filter(row => row.id !== commitment.id);
    expect(() => projectAcpAttachment(h.root, attachment, withoutCommitment)).toThrow(/cannot be replayed \(evidence-inconsistent\)/);
    // The session/load door enforces the same ordering: the projection passes its own history to the attachment projector.
    expect(() => projectSessionUpdates(h.root, withoutCommitment, 0, { includeUser: true })).toThrow(/evidence-inconsistent/);
    const path = resolveSpillPath(h.root, extractSpillRef(attachment.meta_json)!.locator!)!;
    const encoded = readFileSync(path);
    const flipped = Buffer.from(encoded); flipped[flipped.length - 1] ^= 0x01;
    writeFileSync(path, flipped);
    expect(() => projectAcpAttachment(h.root, attachment, events)).toThrow(/evidence-inconsistent/);
    rmSync(path);
    expect(() => projectAcpAttachment(h.root, attachment, events)).toThrow(/payload-missing/);
  });

  test("request derivation reports a modified object as inconsistent evidence and a deleted commitment row as unreconstructable evidence", async () => {
    const h = opened();
    const original = png(h.cap + 1);
    h.writer.recordUserAttachment({ filename: "large.png", content: original, mimeType: "image/png", kind: "image" });
    const store = new LocalCredentialsService({ env: {}, homeDir: join(h.root, "empty-credentials"), projectDir: null, includeDotenv: false, watch: false });
    credentials.push(store);
    const registry = new AdapterRegistry();
    registry.register({ providerId: "spill-fixture", adapter: anthropicAdapter, baseUrl: "https://spill.invalid", credentialRef: null, models: ["fixture-model"] });
    const runtime = new LlmRuntime({ session: h.writer, credentials: store, registry, transport: async () => sseResponse() });
    await drain(runtime.prepare({ providerId: "spill-fixture", model: "fixture-model", params: { stream: true, max_tokens: 64 }, systemPromptEventId: h.system.eventId, tools: null }).stream());
    h.writer.endStep({ stopReason: "complete", usage: null }); h.writer.endTurn({ reason: "complete" }); h.writer.sealTurn();
    h.writer.close({ reason: "fixture-completed" }); writers.delete(h.writer);
    const sessionId = h.writer.sessionId;
    expect(deriveSessionRequests({ workspace: h.root, sessionId })[0]).toMatchObject({ status: "reconstructed" });
    const { commitment, attachment } = attachmentRows(coldRows(h.root, sessionId));
    const path = resolveSpillPath(h.root, extractSpillRef(attachment.meta_json)!.locator!)!;
    const encoded = readFileSync(path);
    const flipped = Buffer.from(encoded); flipped[flipped.length - 1] ^= 0x01;
    writeFileSync(path, flipped);
    expect(deriveSessionRequests({ workspace: h.root, sessionId })[0]).toMatchObject({ status: "evidence-inconsistent", bytes: null });
    writeFileSync(path, encoded);
    expect(deriveSessionRequests({ workspace: h.root, sessionId })[0]).toMatchObject({ status: "reconstructed" });
    const db = new Database(join(h.root, ".amc", "evidence.sqlite"));
    try { dropTriggers(db); db.prepare("DELETE FROM evidence_events WHERE id = ?").run(commitment.id); } finally { db.close(); }
    expect(deriveSessionRequests({ workspace: h.root, sessionId })[0]).toMatchObject({ status: "evidence-inconsistent", bytes: null });
  });

  test("a signed lifecycle erasure without a signed subject approval still reports payload missing", async () => {
    const { root, cap, sessionId, events, commitment, attachment, ref, path, encoded } = await recordedSpillRequest();
    const before = await verifyAgentRun(root, sessionId);
    expect(before.ledgerOk).toBe(true);
    expect(before.requests).toMatchObject([{ status: "reconstructed" }]);
    rmSync(path);
    const silent = await verifyAgentRun(root, sessionId);
    restoreSpillObject(root, ref, encoded);
    expect(eraseSessionSpills({ workspace: root, events, scope: { eventIds: [commitment.id, attachment.id] }, reason: "fixture erasure",
      privateRequest: { id: "33b555bf-7651-4885-85b4-92a6a85bf846", maxBytes: cap + 1, beforeRemove: () => undefined } }).auditEventIds).toHaveLength(2);
    const erased = await verifyAgentRun(root, sessionId), rendered = renderVerifyReport(erased);
    expect(erased).toMatchObject({ ok: false, ledgerOk: true, requests: [{ status: "payload-missing" }] });
    expect(erased.requests).toEqual(silent.requests);
    expect(rendered).toContain("requests derived    0/1");
    expect(rendered).toContain("payload-missing");
    expect(rendered).not.toContain("payload erased under request");
  });

  test.each(["sqlite", "jsonl"] as const)("%s reports signed subject erasure separately from silent loss", async backend => {
    const fixture = await recordedSpillRequest(backend);
    const { root, sessionId, commitment, attachment, ref, path, encoded } = fixture;
    const publicKeyPem = getPublicKeyPem(root, "monitor"), fingerprint = sha256Hex(publicKeyPem);
    const trust = pinnedTrust([{ publicKeyPem, purposes: ["ledger-row"] }]);
    expect(await verifyAgentRun(root, sessionId, trust)).toMatchObject({ ok: true, requests: [{ status: "reconstructed" }] });

    rmSync(path);
    const missing = await verifyAgentRun(root, sessionId, trust, { reportSubjectErasures: true });
    expect(missing).toMatchObject({ ok: false, ledgerOk: true, integrityOk: false, requests: [{ status: "payload-missing" }] });
    expect(missing).not.toHaveProperty("erasedReferences");
    expect(await verifyFixtureCli(root, sessionId, fingerprint, true)).toMatchObject({ exitCode: 1, errors: [],
      report: { ok: false, requests: [{ status: "payload-missing" }] } });

    restoreSpillObject(root, ref, encoded);
    const operator = vi.spyOn(operatorContext, "interactiveOperator").mockReturnValue({ ok: true });
    let requestId: string;
    try {
      requestId = approveRecordedSpill(fixture);
      expect(eraseSubjectRequest(root, requestId).erasure?.entries).toMatchObject([
        { eventId: commitment.id, status: "removed" }, { eventId: attachment.id, status: "removed" }
      ]);
    } finally { operator.mockRestore(); }
    expect(existsSync(path)).toBe(false);

    const erased = await verifyAgentRun(root, sessionId, trust, { reportSubjectErasures: true });
    expect(erased).toMatchObject({ ok: false, status: "verified-with-erasure", ledgerOk: true, integrityOk: true,
      requests: [{ status: "payload-erased" }], erasedReferences: [{ requestId, erasedTs: expect.any(Number),
        carrierEventId: attachment.id, commitmentEventId: commitment.id }] });
    expect(deriveSessionRequests({ workspace: root, sessionId })[0]).toMatchObject({ bytes: null, derivedDigest: null });
    const rendered = renderVerifyReport(erased);
    expect(rendered).toContain(`payload erased under signed request ${requestId}`);
    expect(rendered.split("\n")[0]).not.toMatch(/\bVERIFIED\b/);
    expect(rendered).toContain("requests derived    0/1");
    expect(rendered).toMatch(/on \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    expect(JSON.stringify(erased)).not.toContain(ref.locator!);
    const admittedRows = vi.fn();
    expect(await verifyAgentRuns(root, [sessionId], trust, admittedRows)).toEqual([erased]);
    expect(admittedRows).not.toHaveBeenCalled();
    expect(await verifyAgentRun(root, sessionId, trust)).toMatchObject({ ok: false, integrityOk: false, requests: [{ status: "payload-missing" }] });
    const defaultCli = await verifyFixtureCli(root, sessionId, fingerprint);
    expect(defaultCli).toMatchObject({ exitCode: 3, errors: [], report: { ok: false, status: "verified-with-erasure", erasedReferences: [{ requestId }] } });
    const accepted = await verifyFixtureCli(root, sessionId, fingerprint, true);
    expect(accepted).toEqual({ ...defaultCli, exitCode: 0 });

  });

  test.each(["sqlite", "jsonl"] as const)("%s reports a signed erasure even after restoring valid input", async backend => {
    const fixture = await recordedSpillRequest(backend);
    const { root, sessionId, ref, encoded, attachment } = fixture;
    const fingerprint = sha256Hex(getPublicKeyPem(root, "monitor"));
    const requestId = eraseRecordedSpill(fixture);
    restoreSpillObject(root, ref, encoded);

    const normal = await verifyFixtureCli(root, sessionId, fingerprint);
    expect(normal).toMatchObject({ exitCode: 3, errors: [], report: { ok: false, ledgerOk: true, integrityOk: true,
      status: "restored-after-erasure", requests: [{ status: "reconstructed" }],
      restoredAfterErasure: [{ reference: attachment.id, requestId, erasedAt: expect.stringMatching(/^\d{4}-/) }] } });
    expect(await verifyFixtureCli(root, sessionId, fingerprint, true)).toEqual(normal);
    const trust = pinnedTrust([{ publicKeyPem: getPublicKeyPem(root, "monitor"), purposes: ["ledger-row"] }]);
    const report = await verifyAgentRun(root, sessionId, trust, { reportSubjectErasures: true });
    const admittedRows = vi.fn();
    expect(await verifyAgentRuns(root, [sessionId], trust, admittedRows)).toEqual([report]);
    expect(admittedRows).not.toHaveBeenCalled();
    const text = renderVerifyReport(report);
    expect(text).toContain(`this input was erased under signed request ${requestId}`);
    expect(text).toContain("is present again");
    expect(text.split("\n")[0]).not.toMatch(/\bVERIFIED\b/);
    expect(text).toContain("requests derived    1/1");
  });

  test.each(["sqlite", "jsonl"] as const)("%s reports two genuine removals of the same spill, with the last one current", async backend => {
    const fixture = await recordedSpillRequest(backend);
    const { root, sessionId, ref, encoded, attachment } = fixture;
    const fingerprint = sha256Hex(getPublicKeyPem(root, "monitor"));
    const first = eraseRecordedSpill(fixture);
    restoreSpillObject(root, ref, encoded);
    const second = eraseRecordedSpill(fixture);

    const result = await verifyFixtureCli(root, sessionId, fingerprint);
    expect(result).toMatchObject({ exitCode: 3, report: { ok: false, status: "verified-with-erasure",
      requests: [{ status: "payload-erased" }], erasedReferences: [
        { requestId: first, carrierEventId: attachment.id, latest: false }, { requestId: second, carrierEventId: attachment.id, latest: true }
      ] } });
  });

  test.each(["sqlite", "jsonl"] as const)("%s names the signed erasure when the monitor has no pin", async backend => {
    const fixture = await recordedSpillRequest(backend);
    const { root, sessionId } = fixture;
    const requestId = eraseRecordedSpill(fixture);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    const result = await verifyFixtureCli(root, sessionId, undefined, true, ["--allow-unanchored"]);
    expect(result).toMatchObject({ exitCode: 1, report: { ok: false, ledgerOk: true, integrityOk: false,
      unanchoredErasureRecords: [{ requestId }], requests: [{ status: "payload-missing",
        detail: "A signed erasure record exists for this input. It cannot be relied on without the monitor pin." }] } });
    expect(result.report).not.toHaveProperty("status");
    expect(result.report).not.toHaveProperty("erasedReferences");
    expect(renderVerifyReport(result.report as Parameters<typeof renderVerifyReport>[0]).split("\n")[0])
      .toBe(`session ${sessionId}: INCOMPLETE RUN: signed erasure record has no monitor pin`);
    expect(await verifyFixtureCli(root, sessionId, undefined)).toEqual(result);
  });

  test.each(["sqlite", "jsonl"] as const)("%s reports erasure alongside a different quarantined session", async backend => {
    const fixture = await recordedSpillRequest(backend);
    const { root, sessionId } = fixture;
    const fingerprint = sha256Hex(getPublicKeyPem(root, "monitor"));
    const requestId = eraseRecordedSpill(fixture);
    const orphan = "separate-orphan-fixture";
    const store = openSessionEventStore(root);
    try { store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: {} }); }
    finally { store.close(); }
    const operator = vi.spyOn(operatorContext, "interactiveOperator").mockReturnValue({ ok: true });
    try { await publishSessionQuarantine(root, orphan, "quarantine", { expectedMonitorFingerprint: fingerprint }); }
    finally { operator.mockRestore(); }

    const result = await verifyFixtureCli(root, sessionId, fingerprint);
    expect(result).toMatchObject({ exitCode: 3, report: { ok: false, integrityOk: true, status: "verified-with-quarantine",
      quarantinedSessions: [orphan], erasedReferences: [{ requestId }], requests: [{ status: "payload-erased" }] } });
    const both = await verifyFixtureCli(root, sessionId, fingerprint, true, ["--accept-quarantined", "--accept-unanchored-quarantine"]);
    expect(both).toEqual(result);
    expect(renderVerifyReport(result.report as Parameters<typeof renderVerifyReport>[0]).split("\n")[0])
      .toBe(`session ${sessionId}: INCOMPLETE RUN: signed erasure and quarantined sessions`);
  });

  test("a scoped reread refuses a changed orphan behind the same quarantined session ID", async () => {
    const { root, sessionId } = await recordedSpillRequest("sqlite");
    const fingerprint = sha256Hex(getPublicKeyPem(root, "monitor"));
    const orphan = "changed-quarantine-fixture";
    const appendOrphan = () => {
      const store = openSessionEventStore(root);
      try { store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: {} }); }
      finally { store.close(); }
    };
    appendOrphan();
    const operator = vi.spyOn(operatorContext, "interactiveOperator").mockReturnValue({ ok: true });
    try { await publishSessionQuarantine(root, orphan, "quarantine", { expectedMonitorFingerprint: fingerprint }); }
    finally { operator.mockRestore(); }
    appendOrphan();

    const limits = { rows: 2000, sessions: 100, fileBytes: 16 * 1024 * 1024 };
    expect(() => loadBoundedSessionEventHistory({ workspace: realpathSync(root), sessionId, requireSealed: true,
      expectedMonitorFingerprint: fingerprint }, { sqlite: limits, jsonl: limits }, [orphan])).toThrow();
  });

  test("reports a restored input alongside another missing input in the same request", async () => {
    const fixture = await recordedSpillRequest("sqlite", 2);
    const { root, sessionId, events, attachment, path, ref, encoded } = fixture;
    const fingerprint = sha256Hex(getPublicKeyPem(root, "monitor"));
    const other = events.find(row => row.event_type === "user/attachment" && row.id !== attachment.id)!;
    const otherRef = extractSpillRef(other.meta_json)!;
    const otherCommitment = events.find(row => row.event_type === SPILL_COMMITMENT_EVENT_TYPE
      && extractSpillRef(row.meta_json)?.locator === otherRef.locator)!;
    const otherPath = resolveSpillPath(root, otherRef.locator!)!;
    const otherEncoded = readFileSync(otherPath);
    const restoredId = eraseRecordedSpill({ ...fixture, commitment: otherCommitment, attachment: other, path: otherPath,
      ref: otherRef, encoded: otherEncoded });
    restoreSpillObject(root, otherRef, otherEncoded);

    rmSync(path);
    const failure = await verifyFixtureCli(root, sessionId, fingerprint, true);
    expect(failure).toMatchObject({ exitCode: 1, report: { ok: false, requests: [{ status: "payload-missing" }],
      restoredAfterErasure: [{ reference: other.id, requestId: restoredId }] } });
    expect(failure.report).not.toHaveProperty("status");

    restoreSpillObject(root, ref, encoded);
    const erasedId = eraseRecordedSpill(fixture);
    const report = await verifyFixtureCli(root, sessionId, fingerprint, true);
    expect(report).toMatchObject({ exitCode: 3, report: { ok: false, status: "restored-after-erasure",
      erasedReferences: [{ requestId: erasedId }], restoredAfterErasure: [{ reference: other.id, requestId: restoredId }],
      requests: [{ status: "payload-erased" }] } });
  });

  test("one signed request that erases two inputs of the same model request explains both", async () => {
    const fixture = await recordedSpillRequest("sqlite", 2);
    const { root, sessionId, events, attachment } = fixture;
    const other = events.find(row => row.event_type === "user/attachment" && row.id !== attachment.id)!;
    const otherCommitment = events.find(row => row.event_type === SPILL_COMMITMENT_EVENT_TYPE
      && extractSpillRef(row.meta_json)?.locator === extractSpillRef(other.meta_json)?.locator)!;
    const requestId = eraseRecordedSpill(fixture, [otherCommitment, other]);
    const result = await verifyFixtureCli(root, sessionId, sha256Hex(getPublicKeyPem(root, "monitor")));
    expect(result).toMatchObject({ exitCode: 3, report: { ok: false, status: "verified-with-erasure", requests: [{ status: "payload-erased" }] } });
    expect((result.report as { erasedReferences: { carrierEventId: string; requestId: string }[] }).erasedReferences
      .map(item => [item.carrierEventId, item.requestId]).sort()).toEqual([[attachment.id, requestId], [other.id, requestId]].sort());
  });

  test("validation names a real signed erasure and a restored erased input when it leaves the session out", async () => {
    const fixture = await recordedSpillRequest("sqlite");
    const { root, sessionId, ref, encoded } = fixture;
    eraseRecordedSpill(fixture);
    const collect = async () => (await collectValidationSessions({ workspace: root, agentId: "default", since: 0, now: Date.now(),
      validationAuthority: captureValidationEvidenceKeys(root) })).unverifiable.filter(entry => entry.id === sessionId);
    expect(await collect()).toEqual([{ kind: "session-chain", id: sessionId,
      reason: "A model input was erased under a signed request. AMC could not rebuild the recorded model request." }]);
    restoreSpillObject(root, ref, encoded);
    expect(await collect()).toEqual([{ kind: "session-chain", id: sessionId, reason: "A model input erased under a signed request is present again." }]);
  });

  test("an erased request and an unexplained second request leave the session status absent", async () => {
    const fixture = await recordedSpillRequest("sqlite", 2, true);
    const { root, sessionId, events, attachment } = fixture;
    const other = events.find(row => row.event_type === "user/attachment" && row.id !== attachment.id)!;
    rmSync(resolveSpillPath(root, extractSpillRef(other.meta_json)!.locator!)!);
    const requestId = eraseRecordedSpill(fixture);
    const result = await verifyFixtureCli(root, sessionId, sha256Hex(getPublicKeyPem(root, "monitor")), true);
    expect(result).toMatchObject({ exitCode: 1, report: { ok: false, ledgerOk: true, integrityOk: false,
      erasedReferences: [{ requestId }], requests: [{ status: "payload-erased" }, { status: "payload-missing" }] } });
    expect(result.report).not.toHaveProperty("status");
  });

  test("one approved erasure cannot account for an unexplained absence in the same request", async () => {
    const fixture = await recordedSpillRequest("sqlite", 2);
    const { root, sessionId, events, attachment, path } = fixture;
    const other = events.find(row => row.event_type === "user/attachment" && row.id !== attachment.id)!;
    const otherPath = resolveSpillPath(root, extractSpillRef(other.meta_json)!.locator!)!;
    expect(otherPath).not.toBe(path);
    const trust = pinnedTrust([{ publicKeyPem: getPublicKeyPem(root, "monitor"), purposes: ["ledger-row"] }]);
    const operator = vi.spyOn(operatorContext, "interactiveOperator").mockReturnValue({ ok: true });
    try { eraseSubjectRequest(root, approveRecordedSpill(fixture)); }
    finally { operator.mockRestore(); }
    expect(existsSync(path)).toBe(false);
    rmSync(otherPath);

    const report = await verifyAgentRun(root, sessionId, trust, { reportSubjectErasures: true });
    expect(report).toMatchObject({ ok: false, integrityOk: false, ledgerOk: true, requests: [{ status: "payload-missing" }] });
    expect(report).not.toHaveProperty("status");
    expect(report).not.toHaveProperty("erasedReferences");
  });

  test("retention, erasure and export already cover the spilled attachment through its signed references", () => {
    const h = opened();
    const original = png(h.cap + 1);
    h.writer.recordUserAttachment({ filename: "large.png", content: original, mimeType: "image/png", kind: "image" });
    const events = h.writer.readEvents();
    const { commitment, attachment } = attachmentRows(events);
    const inventory = inventorySessionSpills({ workspace: h.root, events });
    expect(inventory.ok).toBe(true);
    expect(inventory.entries).toHaveLength(1);
    expect(inventory.entries[0]).toMatchObject({ status: "retained", eventIds: [commitment.id, attachment.id].sort() });
    const destination = join(h.root, "spill-export");
    const exported = exportSessionSpills({ workspace: h.root, events, destination });
    expect(exported.entries).toHaveLength(1); expect(exported.entries[0]!.status).toBe("exported");
    const erased = eraseSessionSpills({ workspace: h.root, events, scope: { sessionIds: [h.writer.sessionId] }, reason: "fixture erasure" });
    expect(erased.ok).toBe(true); expect(erased.entries[0]!.status).toBe("removed");
    expect(existsSync(resolveSpillPath(h.root, attachment && extractSpillRef(attachment.meta_json)!.locator!)!)).toBe(false);
    const payload = readEventPayload(h.root, attachment) as { bytes: Buffer };
    expect(resolveSpilledInputPayload({ workspace: h.root, event: attachment, payload: payload.bytes, events })).toMatchObject({ status: "missing" });
    expect(() => projectAcpAttachment(h.root, attachment, events)).toThrow(/payload-missing/);
    expect(verifySpilledContent(h.root, events)).toMatchObject({ ok: true, errors: [] });
    expect(verifySpilledContent(h.root, events).missing).toHaveLength(2);
  });

  test("above retention.maxBlobBytes the attachment is still refused with the fix named and nothing recorded", () => {
    const h = opened();
    const blobCap = sessionSpillCap(h.root);
    expect(blobCap).toBeGreaterThan(h.cap);
    const before = h.writer.readEvents().length;
    let refusal: unknown;
    try { h.writer.recordUserAttachment({ filename: "huge.txt", content: Buffer.alloc(blobCap + 1, 0x61), mimeType: "text/plain", kind: "text" }); }
    catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(SessionSpillCapError);
    const message = (refusal as Error).message;
    expect(message).toContain(`${blobCap + 1} bytes`); expect(message).toContain(`${blobCap}-byte limit`);
    expect(message).toContain("retention.maxBlobBytes"); expect(message).toContain("amc ops sign");
    expect(h.writer.readEvents()).toHaveLength(before);
    expect(objectFiles(spillRoot(h.root))).toEqual([]);
  });

  test("an audio attachment above the per-event cap is retained behind a signed commitment and resolves to its original bytes", () => {
    // Its provenance validator (src/session/nativeAudioProvenance.ts) now resolves descriptor rows, so audio takes the
    // same door as image and text; tests/sessionInboxSpill.test.ts validates the full inbox-to-attachment sequence.
    const h = opened();
    const audio = wavBytes(0xff81, h.cap + 2 - 44);
    expect(audio.length).toBeGreaterThan(h.cap);
    const before = h.writer.readEvents().length;
    const ref = h.writer.recordUserAttachment({ filename: "long.wav", content: audio, mimeType: "audio/wav", kind: "audio",
      sourceInputEventId: "x", sourceInputIndex: 0, sourceInputFormat: "amc-audio-input@1", sourceContentIndex: 0 });
    const events = h.writer.readEvents();
    expect(events).toHaveLength(before + 2);
    const attachment = events.find(row => row.id === ref.eventId)!;
    const commitment = events[events.indexOf(attachment) - 1]!;
    expect(commitment.event_type).toBe(SPILL_COMMITMENT_EVENT_TYPE);
    expect(JSON.parse(commitment.meta_json)).toMatchObject({ [SPILL_SUBJECT_META_KEY]: "user/attachment", filename: "long.wav" });
    const payload = readEventPayload(h.root, attachment);
    if (payload.status !== "ok") throw new Error(payload.status);
    expect(decodeSpilledInputDescriptor(payload.bytes)).not.toBeNull();
    const resolved = resolveSpilledInputPayload({ workspace: h.root, event: attachment, payload: payload.bytes, events });
    expect(resolved.status).toBe("ok");
    if (resolved.status === "ok") expect(resolved.bytes.equals(audio)).toBe(true);
    // A malformed WAV above the cap is still refused by the media check before any row or object exists.
    expect(() => h.writer.recordUserAttachment({ filename: "junk.wav", content: Buffer.alloc(h.cap + 1), mimeType: "audio/wav", kind: "audio",
      sourceInputEventId: "x", sourceInputIndex: 0, sourceInputFormat: "amc-audio-input@1", sourceContentIndex: 0 })).toThrow();
    expect(h.writer.readEvents()).toHaveLength(before + 2);
  });

  test("before any blob has provisioned the workspace key, the spill store cannot prepare and the attachment is refused with nothing recorded", () => {
    // Spill never provisions a key (docs/SESSION_SPILL_LIFECYCLE.md), so an oversize attachment that would be a
    // session's very first blob fails at `prepare`; the ordinary blob written next provisions the key.
    const fresh = opened({ provision: false });
    const count = fresh.writer.readEvents().length;
    let refusal: unknown;
    try { fresh.writer.recordUserAttachment({ filename: "large.png", content: png(fresh.cap + 1), mimeType: "image/png", kind: "image" }); }
    catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(SpilledInputRetentionError);
    expect((refusal as SpilledInputRetentionError).stage).toBe("prepare");
    expect((refusal as Error).message).toContain("Nothing was recorded");
    expect(fresh.writer.readEvents()).toHaveLength(count);
    expect(objectFiles(spillRoot(fresh.root))).toEqual([]);
    fresh.writer.recordUserMessage("provisions the key");
    fresh.writer.recordUserAttachment({ filename: "large.png", content: png(fresh.cap + 1), mimeType: "image/png", kind: "image" });
    expect(fresh.writer.readEvents()).toHaveLength(count + 3);
    expect(objectFiles(spillRoot(fresh.root))).toHaveLength(1);
  });

  test("a commitment refused at admission never publishes an object or an attachment row", () => {
    let root = "";
    const h = opened({ admission: (input, commit) => {
      if (input.eventType === SPILL_COMMITMENT_EVENT_TYPE) { expect(objectFiles(spillRoot(root))).toEqual([]); throw new Error("fixture: commitment refused"); }
      return commit();
    } });
    root = h.root;
    const before = h.writer.readEvents().length;
    let refusal: unknown;
    try { h.writer.recordUserAttachment({ filename: "large.png", content: png(h.cap + 1), mimeType: "image/png", kind: "image" }); }
    catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(SpilledInputRetentionError);
    expect((refusal as SpilledInputRetentionError).stage).toBe("commit");
    expect(objectFiles(spillRoot(root))).toEqual([]);
    expect(h.writer.readEvents()).toHaveLength(before);
  });

  test("P2-02: an image above the cap in a PHI-run-purpose workspace with no BAA is refused before any row or spill", () => {
    const h = opened();
    initProcessorRegistry(h.root, { schemaVersion: "amc.dataflow-processors/v1", experimental: true,
      processors: [{ processorId: "proc-care", legalName: "Fixture Care Processor",
        contracts: [{ kind: "DPA", reference: "DPA-CARE-1", effective: "2026-01-01", expires: null, dataClasses: ["phi", "pii"] }] }],
      purposes: [{ purposeId: "care", allowedDataClasses: ["phi", "pii"], allowedTools: ["model.request"], allowedProcessors: ["proc-care"] }],
      bindings: [], runPurpose: "care" });
    const before = h.writer.readEvents().length;
    let refusal: unknown;
    try { redactingSessionFor(h.writer).recordUserAttachment({ filename: "chart.png", content: png(h.cap + 1), mimeType: "image/png", kind: "image" }); }
    catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(RedactionRefused);
    expect((refusal as RedactionRefused).reason).toBe("attachment_not_redactable");
    expect(h.writer.readEvents()).toHaveLength(before);
    expect(objectFiles(spillRoot(h.root))).toEqual([]);
  });
});
