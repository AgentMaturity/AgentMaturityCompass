import { answer, ProgramFailure, type ProgramAccess } from "../acp/client/helperProcess.js";
import { limits, ProgramError } from "../acp/client/helpers.js";
import { reserveNativeModelBudget } from "../budgets/nativeBudgetAdmission.js";
import { helperFailures } from "../llm/aiFailures.js";
import { CODEX_REQUEST, readCodexTranscript } from "../llm/providers/codexTrialAdapter.js";
import { helperTextEncoder } from "../llm/request/helperTextEncoder.js";
import { prepareRequest } from "../llm/request/prepareRequest.js";
import { liveTextCommittedMeta, liveTextSettledMeta } from "../session/liveTextCommitRule.js";
import type { PreparedRequest, SessionService } from "../session/sessionService.js";
import { sessionPayloadCap } from "../session/sessionPayloadCap.js";
import { sha256Hex } from "../utils/hash.js";
import { blocked } from "./programAdmission.js";
import { display, unavailable, type ProgramChat } from "./programHistory.js";
import type { LiveWords } from "./nativeTaskLive.js";

export function audit(writer: SessionService, meta: Record<string, unknown>): void {
  writer.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta });
}

export function prepareTurn(writer: SessionService, systemId: string | undefined, prompt: string, expected: Buffer): PreparedRequest {
  const systemPromptEventId = systemId ?? writer.recordSystemPrompt("Personal helper chat").eventId;
  writer.startTurn({ trigger: "user" });
  writer.startStep();
  writer.recordUserMessage(prompt);
  const prepared = prepareRequest(writer, {
    systemPromptEventId,
    model: "codex-default",
    providerId: "helper-codex",
    encoderId: helperTextEncoder.id,
    encoderVersion: helperTextEncoder.version,
    tools: null,
    params: {},
  });
  if (prepared.requestDigest !== sha256Hex(expected)) unavailable();
  return prepared;
}

function parse(text: string, writer: SessionService, turn: number) {
  try {
    const result = readCodexTranscript(Buffer.from(text), Number.MAX_SAFE_INTEGER);
    if (Buffer.byteLength(result.text) > limits.answer) throw new ProgramFailure("OUTPUT_LIMIT");
    if (Buffer.from(result.text).toString() !== result.text || !display(result.text).trim()) throw new ProgramFailure("PROTOCOL");
    return result;
  } catch (error) {
    if (error instanceof ProgramFailure) throw error;
    // Codex has no permission channel here. Reject the entire exchange, even if a final answer followed.
    for (const line of text.split("\n", 5)) {
      let item;
      try {
        item = JSON.parse(line)?.item;
      } catch {
        break;
      }
      if (typeof item?.id === "string" && ["command_execution", "file_change", "mcp_tool_call", "web_search"].includes(item.type)) {
        audit(writer, { auditType: "PROGRAM_PERMISSION_DENIED", turn, kind: item.type, idSha256: sha256Hex(item.id) });
        break;
      }
    }
    throw new ProgramFailure("PROTOCOL");
  }
}

export async function runTurn(input: {
  access: ProgramAccess;
  d: ProgramChat;
  writer: SessionService;
  prepared: PreparedRequest;
  live: LiveWords;
  reviewDigest: string;
  finish: (success: boolean) => void;
}): Promise<void> {
  const { access, d, writer, prepared, live, reviewDigest, finish } = input;
  const { headerEventId, requestDigest } = prepared;
  const started = Date.now(),
    turn = d.revision;
  let sent = false,
    retained = false;
  let reason: ProgramFailure["reason"] | "complete" = "RECORD_FAILED";
  let result: ReturnType<typeof parse> | undefined;
  let recorded = false;
  try {
    try {
      access.check();
      try {
        reserveNativeModelBudget(writer, headerEventId, { url: CODEX_REQUEST, body: prepared.toBytes() });
      } catch {
        blocked();
      }
      audit(writer, {
        auditType: "PROGRAM_STARTED",
        helperId: d.helperId,
        path: d.pin.executable.path,
        version: d.version,
        sha256: d.pin.executable.sha256,
        reviewDigest,
        capabilities: [],
        turn,
      });
      const response = await answer(access, {
        prepared,
        sent: () => {
          sent = true;
        },
      });
      retained = response.retained;
      access.check();
      if (access.signal.aborted) throw new ProgramFailure("STOPPED");
      result = parse(response.text, writer, turn);
      reason = "complete";
    } catch (error) {
      reason = error instanceof ProgramFailure ? error.reason : error instanceof ProgramError ? "STOPPED" : "PROTOCOL";
    }
    const base = {
      headerEventId,
      requestDigest,
      providerId: "helper-codex",
      adapterId: "codex-exec",
      adapterVersion: 1,
      httpStatus: null,
      durationMs: Math.max(0, Date.now() - started),
      dispatchAttempted: sent,
    };
    if (result) {
      const { text, usage: u } = result;
      const bytes = Buffer.from(text);
      const cap = sessionPayloadCap(writer.workspace);
      const parts: Buffer[] = [];
      for (let start = 0; start < bytes.length; ) {
        let end = Math.min(start + cap, bytes.length);
        while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
        if (end <= start) unavailable();
        parts.push(bytes.subarray(start, end));
        start = end;
      }
      const commits = parts.map((part, ordinal) => ({ ordinal, bytes: part.length, sha256: sha256Hex(part) }));
      audit(writer, liveTextCommittedMeta(headerEventId, commits));
      const blocks = commits.map((commit) => {
        const block = writer.recordAssistantBlock({
          blockIndex: commit.ordinal,
          blockKind: "text",
          content: parts[commit.ordinal]!.toString(),
          stopReason: "end_turn",
        });
        if (block.payloadSha256 !== commit.sha256) unavailable();
        return { ...commit, eventId: block.eventId };
      });
      const usage = {
        inputTokens: u.input_tokens - u.cached_input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cached_input_tokens,
        cacheWriteTokens: u.cache_write_input_tokens ?? null,
        reasoningTokens: u.reasoning_output_tokens ?? null,
      };
      const outcome = writer.recordRequestOutcome({
        ...base,
        outcome: "completed",
        finishReason: "stop",
        usage,
        blocks: blocks.map(({ eventId, ordinal }) => ({ eventId, ordinal, kind: "text", status: "completed", reason: null })),
      });
      audit(writer, liveTextSettledMeta({ headerEventId, outcomeEventId: outcome.eventId, verdict: "complete", blocks }));
    } else {
      writer.recordRequestOutcome({
        ...base,
        outcome: "failed",
        finishReason: reason === "STOPPED" ? "aborted" : "error",
        blocks: [],
        failure: {
          code: reason,
          message: helperFailures[reason === "complete" ? "RECORD_FAILED" : reason],
          status: null,
          providerRetryAfterMs: null,
          requestId: null,
        },
        policy: { mode: "normal", retryable: false },
        credential: { ref: "codex", configured: true, source: "program" },
      });
    }
    audit(writer, {
      auditType: "PROGRAM_STOPPED",
      turn,
      reason,
      promptSent: sent,
      answerSha256: result ? sha256Hex(result.text) : null,
      retained,
    });
    recorded = true;
    writer.endStep({ stopReason: result ? "end_turn" : "error", usage: null });
    writer.endTurn({ reason: result ? "complete" : "error" });
    writer.sealTurn();
    writer.releaseWithoutClosing();
    finish(!!result);
    if (result) {
      const identity = { sessionId: d.sessionId, headerEventId };
      live.take({ ...identity, text: display(result.text) });
      live.take({ ...identity, end: { truncated: false } });
    }
    live.end(!!result);
  } catch {
    if (!recorded) {
      try {
        audit(writer, { auditType: "PROGRAM_STOPPED", turn, reason: "RECORD_FAILED", promptSent: sent, answerSha256: null, retained });
        writer.endStep({ stopReason: "error", usage: null });
        writer.endTurn({ reason: "error" });
        writer.sealTurn();
        writer.releaseWithoutClosing();
        finish(false);
      } catch {
        writer.disposeWithoutClosing();
      }
    } else writer.disposeWithoutClosing();
    live.end(false);
    throw new ProgramFailure("RECORD_FAILED");
  }
}
