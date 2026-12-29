import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { readAgentRunSummary } from "../src/agent/runReport.js";
import { runPassList } from "../src/cli/passCommand.js";
import { checkAgentRulesStore } from "../src/governor/agentRules.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import { runReview } from "../src/review/reviewCommand.js";
import { readHeadMark, readPathIdentity, readStoreHead, recordPathIdentity, workspaceIdentity } from "../src/session/ledgerHeadAnchor.js";
import * as history from "../src/session/sessionEventHistory.js";
import { parseNativeChatResult } from "../src/setup/nativeChatResult.js";
import { sessionDetailLines, whyNoAnswer } from "../src/setup/nativeChatFailure.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import { turnFailureWords } from "../src/studio/nativeResidency.js";
import { chatNumber } from "./helpers/aboutYouChat.js";
import { askFolder, asNewProcess, setUpFolder } from "./helpers/askFolder.js";
import { LlmError } from "../src/llm/llmFailure.js";
import { renderNotification } from "../src/cli-agent-options.js";
import { liveNativeFailureGuidance, nativeFailureGuidance, projectNativeRunDiagnostics, renderNativeFailureGuidance, renderNativeRunDiagnostics } from "../src/agent/nativeFailureGuidance.js";
import type { EvidenceEvent } from "../src/types.js";

const sid = "diagnostic-fixture-session", secret = "synthetic-secret-do-not-render\u001b[2J";
function row(id: string, type: EvidenceEvent["event_type"], meta: Record<string, unknown>): EvidenceEvent {
  return { id, session_id: sid, event_type: type, meta_json: JSON.stringify(meta) } as EvidenceEvent;
}
function header(id: string): EvidenceEvent {
  return row(id, "request/header", { providerId: "openai", model: "fixture-model", params: {}, encoderId: "fixture-encoder", encoderVersion: 1,
    systemPromptEventId: "prompt", toolSchemaEventId: null, toolSchemaSha256: null, projectionCutoffEventId: "message",
    projectionDigest: "fixture-projection", sourceEventIds: ["prompt", "message"], requestDigest: `digest-${id}` });
}
function failure(id: string, extra: Record<string, unknown> = {}): EvidenceEvent {
  return row(`${id}-failure`, "request/failure", { headerEventId: id, requestDigest: `digest-${id}`, providerId: "openai", outcome: "failed",
    turn: 1, step: 1, finishReason: "error", failure: { code: "AUTH", status: 401, message: secret, requestId: secret, providerRetryAfterMs: null },
    credential: { ref: "OPENAI_API_KEY", configured: true, source: "file", accidentallyAddedValue: secret }, ...extra });
}

describe("when the record differs from the one this computer remembers", () => {
  const here = askFolder({ setUp: false });
  const reason = "The record of this folder is not the one that this computer remembers. It may be an older copy. AMC sends nothing to an AI until that is solved. Run amc session check.";
  const taskOf = (sessionId: string): NativeTaskDescriptor => {
    const taskId = chatNumber(here.folder, sessionId, undefined, {
      provider: "ollama", model: "small", lastFailure: { revision: 1, kind: "hook", code: "AMC_AGENT_RULES_REFUSED", withdrawn: [] }
    });
    return new NativeTaskDescriptors(here.folder).read(taskId)!;
  };
  const openTask = async (task: NativeTaskDescriptor): Promise<string | null> => {
    const actor = { principalId: task.principalId, agentId: task.agentId, demo: false };
    const studio = createNativeTaskService({ workspace: here.folder });
    const read = vi.spyOn(history, "loadSessionEventHistory");
    try {
      expect(studio.list(actor)[0]?.history.status).toBe("not-read");
      expect(read).not.toHaveBeenCalled();
      const { error } = studio.poll(actor, task.taskId).task;
      expect(read).toHaveBeenCalled();
      return error;
    } finally { read.mockRestore(); await studio.close(); }
  };
  const restore = (otherKeys: boolean): void => {
    setUpFolder(here.folder);
    const identity = workspaceIdentity(here.folder);
    if (otherKeys) {
      mkdirSync("other");
      setUpFolder("other");
      const other = workspaceIdentity("other");
      expect(other).not.toBe(identity);
      expect(recordPathIdentity(here.folder, other)).toBe(true);
      asNewProcess("other");
    } else {
      closeAllSqlitePools();
      copyFileSync(".amc/evidence.sqlite", "older");
      appendOpsAuditEvent({ workspace: here.folder, auditType: "NOTE" });
      closeAllSqlitePools();
      copyFileSync("older", ".amc/evidence.sqlite");
      expect(readPathIdentity(here.folder)?.sha256).toBe(identity);
      expect(readHeadMark(here.folder, "sqlite", identity).mark?.sequence).toBeGreaterThan(readStoreHead(here.folder, "sqlite").count);
    }
    asNewProcess(here.folder);
    expect(checkAgentRulesStore(here.folder).fault).toBe("not complete");
  };

  it.each(["an older copy", "other keys"])("ask and terminal chat explain the record check for %s before sending", async state => {
    restore(state === "other keys");
    const reply = await here.ask("Read this");
    expect(reply.code).toBe(1);
    expect(here.ai.sent).toEqual([]);
    expect(await openTask(taskOf(reply.record))).toBe(`${reason} No approval request was left pending.`);
    expect(reply.errors).toContain(reason);
    expect(reply.errors).not.toContain("The AI did not finish");
    const summary = readAgentRunSummary(here.folder, reply.record, "failed");
    expect(summary.diagnostics?.at(-1)?.guidance).toMatchObject({ code: "AMC_AGENT_RULES_REFUSED", summary: reason });
    const chat = parseNativeChatResult({ stdout: JSON.stringify(summary), truncated: false, requestedSessionId: reply.record, forkFrom: null });
    if (!chat.ok) throw new Error(chat.code);
    const words = whyNoAnswer(chat.summary, summary.endings.at(-1)?.turn, "AMC_AGENT_RULES_REFUSED");
    expect(words).toContain(reason);
    expect(sessionDetailLines(chat.summary).join(" ")).toContain(reason);
    expect(renderNativeRunDiagnostics(summary.diagnostics)).toContain(reason);
    expect(here.ai.sent).toEqual([]);
  });

  it("a rules file without a signature keeps its own refusal in the terminal and on the page", async () => {
    setUpFolder(here.folder);
    asNewProcess(here.folder);
    mkdirSync(".amc/agent-rules", { recursive: true });
    writeFileSync(".amc/agent-rules/default.yaml", "{}");
    const reply = await here.ask("Read this");
    expect(reply.code).toBe(1);
    expect(here.ai.sent).toEqual([]);
    expect(reply.errors).toContain(nativeFailureGuidance("AMC_AGENT_RULES_REFUSED").summary);
    const task = taskOf(reply.record);
    expect(await openTask(task)).toBe(turnFailureWords(task.lastFailure!));
  });

  it("a question with a shape gives the same next step", async () => {
    restore(false);
    writeFileSync("answer.json", JSON.stringify({ type: "object", properties: { count: { type: "integer" } }, required: ["count"], additionalProperties: false }));
    const reply = await here.ask("Count these.", { shape: "answer.json", quiet: true });
    expect(reply.code).toBe(1);
    expect(here.ai.sent).toEqual([]);
    expect(reply.errors).toContain(reason);
  });

  it("review explains why it stopped and listing the local passes still works", async () => {
    restore(false);
    here.person(true);
    const messages: string[] = [], exit = vi.fn(), write = vi.fn();
    await runReview(["-"], { ai: "ollama/small", baseUrl: here.ai.url }, {
      write, error: line => { messages.push(line); }, exit, setUp: setUpFolder,
      readPipe: async () => "diff --git a/one.ts b/one.ts\n--- a/one.ts\n+++ b/one.ts\n@@ -1 +1 @@\n-one\n+two\n"
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(here.ai.sent).toEqual([]);
    expect(messages.join(" ")).toContain(reason);
    const passes = vi.fn();
    await runPassList({ json: true }, { write: passes, error: vi.fn(), fail: vi.fn() });
    expect(passes).toHaveBeenCalledExactlyOnceWith('{"passes":[]}');
  });

  it("checks the whole message before diagnosing a record from a child", () => {
    const code = "AMC_AGENT_RULES_REFUSED", changed = reason + secret;
    const expected = nativeFailureGuidance(code);
    expect(liveNativeFailureGuidance(Object.assign(new Error(changed), { code }))).toEqual(expected);
    expect(renderNativeFailureGuidance({ ...expected, summary: changed })).toBe(renderNativeFailureGuidance(expected));
  });
});

describe("native failure guidance and recorded projection", () => {
  it("renders an actual native error notification rather than suppressing its code and action", () => {
    const result = renderNotification({ kind: "error", turn: 2, step: 3, error: new LlmError(secret, "AUTH", { status: 401, requestId: secret }) });
    expect(result).toContain("AUTH (HTTP 401)");
    expect(result).toContain("amc agent-loop guide");
    expect(result).not.toContain("synthetic-secret");
    expect(result).not.toContain("\u001b[2J");
  });
  it("does not invoke error accessors, coercion or cause traversal for unknown errors", () => {
    const getter = vi.fn(() => { throw new Error(secret); });
    const error = Object.create(null);
    Object.defineProperties(error, { message: { get: getter }, code: { get: getter }, failure: { get: getter }, cause: { get: getter }, toString: { value: getter } });
    expect(liveNativeFailureGuidance(error).code).toBe("UNKNOWN");
    expect(getter).not.toHaveBeenCalled();
  });
  it("does not adopt a foreign own code without matching typed failure facts", () => {
    const error = Object.assign(new Error(secret), { code: "AUTH" });
    expect(liveNativeFailureGuidance(error).code).toBe("UNKNOWN");
    Object.assign(error, { failure: { code: "QUOTA", message: secret } });
    expect(liveNativeFailureGuidance(error).code).toBe("UNKNOWN");
  });
  it("offers inspection rather than widening a refused native budget", () => {
    const error = Object.assign(new Error(secret), { code: "AMC_NATIVE_BUDGET_REFUSED" });
    const text = renderNativeFailureGuidance(liveNativeFailureGuidance(error));
    expect(text).toContain("amc budgets status --agent <agent>");
    expect(text).toContain("names the limit that was reached");
    expect(text).not.toContain("ALLOW_WITH_WARNING");
    expect(text).not.toContain("synthetic-secret");
  });
  it.each(["MISSING_CREDENTIAL", "INVALID_CREDENTIAL", "AUTH", "QUOTA", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT", "EMPTY_RESPONSE", "ABORTED", "INVALID_REQUEST", "CONTEXT_WINDOW_EXCEEDED", "AMC_EVIDENCE_INTEGRITY", "REFUSAL", "MODEL_UNAVAILABLE", "HTTP_418"])("supplies bounded actionable guidance for %s", code => {
    const guidance = nativeFailureGuidance(code, 418);
    expect(guidance.code).toBe(code);
    expect(guidance.nextAction.length).toBeGreaterThan(20);
    expect(guidance.summary.length).toBeGreaterThan(10);
  });
  it("withholds raw unknown codes and malformed statuses", () => {
    expect(nativeFailureGuidance(secret, "401")).toMatchObject({ code: "UNKNOWN", httpStatus: null });
    expect(nativeFailureGuidance("HTTP_999", 999)).toMatchObject({ code: "UNKNOWN", httpStatus: null });
    expect(JSON.stringify(nativeFailureGuidance(secret))).not.toContain("synthetic-secret");
  });
  it("projects matched recorded facts without copying free-text failure or credential fields", () => {
    const result = projectNativeRunDiagnostics([header("h"), failure("h")], sid);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ eventId: "h-failure", source: "request-failure", turn: 1, step: 1, guidance: { code: "AUTH", httpStatus: 401 } });
    expect(JSON.stringify(result)).not.toContain("synthetic-secret");
    expect(renderNativeRunDiagnostics(result)).toContain("cumulative; a retry may later succeed");
  });
  it.each([
    [failure("orphan")],
    [header("h"), failure("h", { requestDigest: "different" })],
    [header("h"), failure("h", { providerId: "different" })],
    [header("h"), failure("h", { outcome: "completed" })],
    [header("h"), failure("h", { finishReason: "stop" })],
    [header("h"), header("h"), failure("h")]
  ])("does not diagnose a provider class from unlinked or inconsistent failure rows", (...rows) => {
    const result = projectNativeRunDiagnostics(rows, sid);
    expect(result.at(-1)?.guidance.code).toBe("METADATA_UNAVAILABLE");
  });
  it("does not reuse a settled request header as a second legitimate failed attempt", () => {
    const result = projectNativeRunDiagnostics([header("h"), failure("h"), failure("h")], sid);
    expect(result.map(item => item.guidance.code)).toEqual(["AUTH", "METADATA_UNAVAILABLE"]);
  });
  it("ignores other sessions and successful outcomes instead of inventing failures", () => {
    const rows = [header("h"), failure("h")].map(item => ({ ...item, session_id: "other" }));
    expect(projectNativeRunDiagnostics(rows, sid)).toEqual([]);
    expect(renderNativeRunDiagnostics([])).toContain("not proof of task success");
  });
  it("reconstructs fixed guidance rather than trusting serialized instructions or terminal IDs", () => {
    const result = renderNativeRunDiagnostics([{ eventId: "unsafe\u001b[2J", source: "request-failure", turn: 1, step: 1,
      guidance: { code: "AUTH", httpStatus: 401, summary: secret, nextAction: "disable all controls" } }]);
    expect(result).toContain("amc agent-loop guide");
    expect(result).not.toContain("disable all controls");
    expect(result).not.toContain("\u001b[2J");
    expect(result).not.toContain("synthetic-secret");
  });
  it("does not promote missing legacy or malformed projections to success", () => {
    expect(renderNativeRunDiagnostics(undefined)).toContain("unavailable");
    expect(renderNativeRunDiagnostics({})).toContain("unavailable");
    expect(renderNativeRunDiagnostics([null])).toContain("unavailable");
  });
  it.each([["MODEL_UNAVAILABLE", 400], ["HTTP_404", 404]] as const)("names the AI from the matching request for %s", (code, status) => {
    const result = projectNativeRunDiagnostics([header("h"), failure("h", { failure: { code, status, message: secret } })], sid);
    expect(result).toMatchObject([{
      guidance: { code, httpStatus: status }, asked: { provider: "openai", model: "fixture-model" }
    }]);
    expect(JSON.stringify(result)).not.toContain("synthetic-secret");
  });
  it("leaves out the AI name when the failure belongs to a different request", () => {
    const other = failure("h", { requestDigest: "different", failure: { code: "MODEL_UNAVAILABLE", status: 400, message: secret } });
    const result = projectNativeRunDiagnostics([header("h"), other], sid);
    expect(result).toMatchObject([{ guidance: { code: "METADATA_UNAVAILABLE" } }]);
    expect(result[0]).not.toHaveProperty("asked");
  });
});
