import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import * as payloadReader from "../src/session/eventPayload.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { renderNativeInteractiveToolResults } from "../src/setup/nativeInteractiveResults.js";
import { renderSessionTranscript } from "../src/session/sessionTranscript.js";

// Real signed disposable histories. These tests measure presentation contracts,
// not human usability, installed-package acceptance or provider correctness.
describe("native chat recorded tool results", () => {
  let workspace: string;
  beforeEach(() => {
    for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-native-chat-results");
    workspace = mkdtempSync(join(tmpdir(), "amc-chat-results-"));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  });
  afterEach(() => { lockVault(workspace); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });
  function start(backend: "sqlite" | "jsonl" = "jsonl", spill = false): SessionService {
    const session = new SessionService(workspace, openSessionEventStore(workspace, backend),
      spill ? { maxInlineBytes: 1024, previewHeadBytes: 32, previewTailBytes: 16 } : {});
    session.open({ sessionId: "result-session", agentId: "default", harnessVersion: "synthetic-chat-results",
      compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
    return session;
  }
  function turn(session: SessionService, content: string, outcome: "OK" | "ERROR" | "TOOL_OUTCOME_UNKNOWN" | "DENIED" = "OK", calls = 1): void {
    session.startTurn({ trigger: "user" }); session.startStep();
    for (let index = 0; index < calls; index++) {
      const toolCallId = `call-${session.sessionId}-${index}-${content.length}`;
      session.recordToolCall({ toolCallId, toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
      session.recordToolResult({ toolCallId, outcome, exitCode: outcome === "OK" ? 0 : outcome === "ERROR" ? 42 : null,
        timedOut: false, denied: outcome === "DENIED", content });
    }
    session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
  }
  function finish(session: SessionService): void { session.close({ reason: "completed" }); session.disposeWithoutClosing(); }

  it.each(["sqlite", "jsonl"] as const)("shows only the latest %s turn and keeps the recorded outcome separate", backend => {
    const session = start(backend); turn(session, "old result"); turn(session, "latest result", "ERROR"); finish(session);
    const before = loadSessionEventHistory({ workspace }).headEventHash;
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines.split("\n")).toHaveLength(1); expect(lines).toContain("fs.read"); expect(lines).toContain("failed");
    expect(lines).toContain("exit 42"); expect(lines).toContain("latest result"); expect(lines).not.toContain("old result");
    expect(loadSessionEventHistory({ workspace }).headEventHash).toBe(before);
  });
  it("shows a refusal's whole reason, so a hook's own words are not cut off (UX-03)", () => {
    const reason = `[amc] guard denied: hooks.json sha256 ${"a".repeat(64)} PreToolUse #1: QA guard: shell is blocked in this folder`;
    const session = start(); turn(session, `${reason}\u001b[2J`, "DENIED"); finish(session);
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines).toContain("denied: guard denied: hooks.json");
    expect(lines).toContain("QA guard: shell is blocked in this folder");
    expect(lines).not.toContain("\u001b");
  });
  it("escapes terminal controls in results and never turns an unknown outcome into success", () => {
    const session = start(); turn(session, "unsafe\u001b[2J\rtext\u009b", "TOOL_OUTCOME_UNKNOWN"); finish(session);
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines).toContain("outcome unknown"); expect(lines).not.toContain("✓"); expect(lines).not.toContain("\u001b");
    expect(lines).not.toContain("\r"); expect(lines).not.toContain("\u009b"); expect(lines).toContain("unsafe");
  });
  it("labels missing payloads without printing invented or stale result text", () => {
    const session = start(); turn(session, "private result"); finish(session);
    const result = loadSessionEventHistory({ workspace }).events.find(row => row.event_type === "tool/result")!;
    unlinkSync(join(workspace, result.payload_path!));
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines).toContain("recorded output missing"); expect(lines).not.toContain("private result");
  });
  it("refuses a payload reader's bytes when they do not match the signed commitment", () => {
    const session = start(); turn(session, "authentic result"); finish(session);
    vi.spyOn(payloadReader, "readEventPayload").mockReturnValue({ status: "ok", bytes: Buffer.from("forged result") });
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines).toContain("failed its digest check"); expect(lines).not.toContain("forged result");
  });
  it("refuses unauthenticated metadata before reading or presenting its payload", () => {
    const session = start(); turn(session, "must not render"); finish(session);
    const path = join(workspace, ".amc/jsonl/events.jsonl");
    const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    rows.find(row => row.event_type === "tool/result").writer_sig = "forged";
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    const read = vi.spyOn(payloadReader, "readEventPayload");
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines).toContain("Tool results unavailable"); expect(lines).not.toContain("must not render"); expect(read).not.toHaveBeenCalled();
  });
  it("shows each call as one bounded line and names the calls it leaves out", () => {
    const session = start(); turn(session, "long output ".repeat(1000), "OK", 14); finish(session);
    const lines = renderNativeInteractiveToolResults(workspace, "result-session");
    expect(lines).toHaveLength(13); expect(lines[0]).toContain("2 earlier tool calls");
    for (const line of lines.slice(1)) { expect(line).toContain("✓ fs.read"); expect(line.length).toBeLessThan(200); }
  });
  // M-12: `amc session show` prints what was said, not content hashes; text it cannot read is named, never invented.
  it("renders a readable transcript and names a payload it cannot read", () => {
    const session = start();
    session.startTurn({ trigger: "user" }); session.startStep();
    session.recordSystemPrompt("You are an agent.\nRules follow.");
    session.recordUserMessage("Summarise the notes");
    session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "## Summary\n- two lines" });
    session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn(); finish(session);
    const events = loadSessionEventHistory({ workspace }).events.filter(row => row.session_id === "result-session");
    const shown = renderSessionTranscript(workspace, events, 80);
    expect(shown.unreadable).toBe(0);
    expect(shown.lines.join("\n")).toMatch(/System:\n {2}\[system prompt, 2 lines\][\s\S]*You:\n {2}Summarise the notes[\s\S]*Agent:\n {2}Summary\n {4}• two lines/);
    const user = events.find(row => row.event_type === "user/message")!;
    unlinkSync(join(workspace, user.payload_path!));
    const missing = renderSessionTranscript(workspace, events, 80);
    expect(missing.unreadable).toBe(1);
    expect(missing.lines.join("\n")).toContain("[text: not readable here]");
    expect(missing.lines.join("\n")).not.toContain("Summarise the notes");
  });
  it("shows an existing spill locator as a preview boundary without decrypting retained output", () => {
    const session = start("jsonl", true); turn(session, "retained output ".repeat(1000)); finish(session);
    const lines = renderNativeInteractiveToolResults(workspace, "result-session").join("\n");
    expect(lines).toContain("retained output"); expect(lines).toContain("session.spill_read"); expect(lines).toContain("preview");
  });

  it.each([
    ["rg missing", 1, "", "it found nothing", true],
    ["diff old new", 1, "< one\n> two", "it found a difference", true],
    ["false", 1, "", "it gave no output", false],
  ] as const)("explains %s on the page, in chat and on the receipt", async (command, exitCode, output, words, fine) => {
    const { receiptOf } = await import("../src/setup/nativeChatReceipt.js");
    const { stepAnswers } = await import("../src/studio/refusedSteps.js");
    const session = start(), toolCallId = "look", sessionId = session.sessionId;
    session.startTurn({ trigger: "user" });
    session.startStep();
    session.recordToolCall({ toolCallId, toolName: "bash", args: JSON.stringify({ command }), dispatch: "native", parentToken: null });
    session.recordProjectedEvidence({ eventType: "audit", payload: "{}", meta: { auditType: "TOOL_CALL_FAILED", callId: toolCallId, toolName: "bash" } });
    session.recordToolResult({ toolCallId, outcome: "ERROR", exitCode, timedOut: false, denied: false, content: output + "\n[amc: exit 1]" });
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    finish(session);
    const { events } = loadSessionEventHistory({ workspace, sessionId });
    const result = events.find(row => row.event_type === "tool/result")!;
    expect(stepAnswers(workspace, "default", events).get(result.id)).toEqual({ ended: { words, fine } });
    expect(renderNativeInteractiveToolResults(workspace, sessionId).join(" ")).toContain(words);
    const receipt = receiptOf(workspace, sessionId);
    expect(receipt).toContain("command");
    expect(receipt?.includes("step failed")).toBe(!fine);
    expect(JSON.parse(result.meta_json)).toMatchObject({ outcome: "ERROR", exitCode });
  });
});

describe("what a command's exit means", () => {
  const silent = "it gave no output", left = "it found nothing, and left out the folder .amc, which is closed for commands";
  it.each([
    ["cat file | /usr/bin/grep 'the | word'", 1, "", "it found nothing"],
    ["git grep -c needle", 1, "notes:0", "it found nothing"],
    ["echo ready && rg x", 1, "ready", "its last search found nothing"],
    ["false && grep x file", 1, "", silent],
    ["false; cmp a b", 1, "files differ", "it found a difference"],
    ["set -e; diff a b", 1, "", silent],
    ["cd missing && rg x", 1, "cd: missing", null],
    ["find . 2>/dev/null", 1, "", left],
    ["grep -r x . 2> /dev/null", 2, "", left],
    ["rg x .", 2, "rg: .amc: Permission denied", left],
    ["rg x .amc", 2, "rg: .amc: Permission denied", null],
    ["rg x .", 2, "rg: docs: Permission denied", null],
    ["./grep x", 1, "", silent],
    ["find . -delete 2>/dev/null", 1, "", silent],
    ["find . -exec echo {} \\; 2>/dev/null", 1, "", silent],
    ["grep x", 0, "x", null],
    ["make", 9, "[amc] rule\n[amc: exit 9]", silent],
  ] as const)("reports %s ending with %i and %s", async (command, exitCode, output, words) => {
    const { commandEnd } = await import("../src/tools/commandEnd.js");
    expect(commandEnd({ args: { command }, exitCode, output, fenced: true })).toEqual(words === null ? null : { words, fine: words !== silent });
  });
});
