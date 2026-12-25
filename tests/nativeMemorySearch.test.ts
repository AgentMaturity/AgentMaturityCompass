import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../src/ledger/ledger.js";
import { writeReasoningMemoryFromEpisode, type ReasoningMemoryItem } from "../src/learning/reasoningMemory.js";
import { removeNativeRecall, reviewReasoningMemory } from "../src/learning/reasoningMemoryReview.js";
import { memorySearchTool, refreshNativeMemory, searchNativeMemory } from "../src/learning/nativeMemory.js";
import { writeEpisodeRecord } from "../src/lifecycle/episodeRecord.js";
import { diagnosticReport } from "./helpers/reasoningMemoryFixture.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { NATIVE_MEMORY_LIMIT } from "../src/learning/reasoningMemoryGate.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { asPerson, cleanupMemoryFixtures, episode, memoryWorkspace, writeLesson } from "./helpers/reasoningMemoryFixture.js";

afterEach(cleanupMemoryFixtures);

function queryCall(workspace: string): ToolExecution {
  return { token: "t", callId: "q", rootCallId: "q", name: "memory_search", agentId: "default", workspace,
    actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { query: "cobalt" }, parentToken: null };
}

function setup() {
  asPerson();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "native-memory-fixture");
  const workspace = memoryWorkspace();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initBudgets(workspace, "default");
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  return workspace;
}

function write(workspace: string, summary: string, run = "earlier-session") {
  const result = writeReasoningMemoryFromEpisode({ workspace, agentId: "default", episodeSelector: episode(workspace, run).episodeId,
    allowedConsumers: ["native"], summaryOverride: summary });
  return result.items[0]!;
}

function review(workspace: string, item: ReasoningMemoryItem, decision: "accept" | "reject" = "accept") {
  return reviewReasoningMemory({ workspace, agentId: item.agentId, memoryId: item.memoryId, reviewedSha256: item.itemSha256, decision,
    factor: { user: "fixture", host: "fixture", how: "typed-passphrase", checked: "fixture" } });
}

function grant(workspace: string) {
  const config = loadToolsConfig(workspace);
  initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: [
    ...config.tools.allowedTools, { name: "memory_search", actionClass: "READ_ONLY" }
  ] } });
}

test("agent-loop run recalls a previously reviewed fact through a recorded tool call", async () => {
  const workspace = setup();
  const accepted = review(workspace, write(workspace, "Cobalt packages need the violet manifest."));
  grant(workspace);
  const program = new Command().exitOverride(), out: string[] = [], errors: string[] = [];
  registerAgentCommands(program, { log: line => out.push(line), error: line => errors.push(line), fail: () => { throw new Error(errors.join("\n")); } });
  const cwd = process.cwd();
  try {
    process.chdir(workspace);
    const request = JSON.stringify({ tool: "memory_search", arguments: { query: "cobalt" } });
    await program.parseAsync(["agent-loop", "run", request, "--provider", "stub", "--tools", "workspace", "--json"], { from: "user" });
    const { sessionId, toolCalls } = JSON.parse(out.at(-1)!);
    expect(toolCalls).toBe(1);
    const events = readNativeSessionEvents(workspace, sessionId);
    const result = events.find(row => row.event_type === "tool/result")!;
    const payload = readEventPayload(workspace, result);
    expect(payload.status).toBe("ok");
    const text = payload.status === "ok" ? payload.bytes.toString() : "";
    expect(text).toContain("violet manifest");
    expect(text).toContain(accepted.auditEventId);
  } finally { process.chdir(cwd); }
}, 60_000);

test("a later native session needs a grant and an individual review, then stops recalling after signed deletion", async () => {
  const workspace = setup();
  const pending = write(workspace, "Cobalt packages need the violet manifest.");
  review(workspace, writeLesson(workspace, "other-run", "Cobalt private lesson"));
  const sessionId = "later-memory-session";
  const ledger = openLedger(workspace);
  ledger.startSession({ sessionId, runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  const call = (callId: string, extra = {}) => ({ callId, toolName: "memory_search",
    rawArguments: JSON.stringify({ query: "cobalt", ...extra }), sessionId, turn: 1, step: 1,
    parentToken: null, dispatch: "native" as const, signal: new AbortController().signal });
  const ungranted = agentToolset({ workspace, agentId: "default", sessionId });
  try {
    expect(ungranted.seam.schemas()?.map(s => s.name)).not.toContain("memory_search");
    expect((await ungranted.seam.execute(call("no-grant"))).outcome).toBe("DENIED");
  } finally { ungranted.close(); }
  grant(workspace);
  const tools = agentToolset({ workspace, agentId: "default", sessionId });
  try {
    expect(tools.seam.schemas()?.map(s => s.name)).toContain("memory_search");
    expect(String((await tools.seam.execute(call("pending"))).content)).not.toContain("violet");
    const accepted = review(workspace, pending);
    const file = join(workspace, ".amc/memory/reasoning/native.md");
    const markdown = readFileSync(file, "utf8");
    expect(markdown).toContain(accepted.auditEventId);
    const result = await tools.seam.execute(call("approved"));
    expect(result.outcome, String(result.content)).toBe("OK");
    expect(String(result.content)).toContain(accepted.auditEventId);
    expect(String(result.content)).toContain("violet");
    expect(String(result.content)).toMatch(/untrusted/i);
    expect(String(result.content)).not.toContain("private lesson");
    expect((await tools.seam.execute(call("scope", { agentId: "other" }))).outcome).not.toBe("OK");
    writeFileSync(file, markdown.replace("violet", "injected"));
    expect(String((await tools.seam.execute(call("tamper"))).content)).not.toMatch(/injected|violet/);
    const removed = review(workspace, accepted.item, "reject");
    expect(readFileSync(file, "utf8")).not.toContain("violet");
    writeFileSync(file, markdown);
    const after = await tools.seam.execute(call("deleted"));
    expect(after.outcome).toBe("OK");
    expect(String(after.content)).not.toContain("violet");
    const db = openLedger(workspace, { readonly: true });
    try { expect(verifyEvidenceEventIntegrity({ ledger: db, eventId: removed.auditEventId, requireSealedSession: true }).chain.ok).toBe(true); }
    finally { db.close(); }
  } finally { tools.close(); }
}, 60_000);

test("a broken item cannot disclose raw data, block other recalls or leave a rejected summary on disk", async () => {
  const workspace = setup();
  const bad = review(workspace, write(workspace, "Cobalt broken", "bad"));
  const good = review(workspace, write(workspace, "Cobalt valid", "good"));
  const root = join(workspace, ".amc/memory/reasoning");
  const file = join(root, "items", bad.item.memoryId + ".json");
  const tool = memorySearchTool(workspace, "default");
  for (const invalid of ["private-fragment", "null", "[]"]) {
    writeFileSync(file, invalid);
    const result = await tool.body(queryCall(workspace));
    expect(result.output).toContain("Cobalt valid");
    expect(result.output).not.toMatch(/private-fragment|Cobalt broken/);
  }
  review(workspace, good.item, "reject");
  expect(readFileSync(join(root, "native.md"), "utf8")).not.toContain("Cobalt");
});

test("recall closes at expiry, isolates populated agents, and treats FTS operators as words", async () => {
  const workspace = setup();
  const { item, auditEventId } = review(workspace, write(workspace, "Cobalt needs a manifest."));
  expect(searchNativeMemory(workspace, "default", "manifest COBALT", 1)).toEqual([
    expect.objectContaining({ memoryId: item.memoryId, reviewEventId: auditEventId, agentId: "default" })
  ]);
  const second = writeEpisodeRecord({ workspace, report: { ...diagnosticReport("other-run"), agentId: "other" },
    source: "cli", command: "amc" }).episode;
  const other = review(workspace, writeReasoningMemoryFromEpisode({ workspace, agentId: "other", episodeSelector: second.episodeId,
    allowedConsumers: ["native"], summaryOverride: "Cobalt private for other." }).items[0]!);
  expect(searchNativeMemory(workspace, "other", "cobalt", 10).map(m => m.reviewEventId)).toEqual([other.auditEventId]);
  expect(searchNativeMemory(workspace, "default", "cobalt", 10).map(m => m.reviewEventId)).toEqual([auditEventId]);
  const tool = memorySearchTool(workspace, "default");
  const request = queryCall(workspace);
  expect((await tool.body(request)).output).not.toContain(other.auditEventId);
  expect(() => tool.body({ ...request, agentId: "other" })).toThrow(/different agent/);
  expect(searchNativeMemory(workspace, "default", "cobalt OR missing", 1)).toEqual([]);
  expect(searchNativeMemory(workspace, "default", "cobalt", 1, Date.parse(item.expiresAt))).toEqual([]);
});

test("escaped summaries evict the oldest rows before the view exceeds 64 KiB", () => {
  const workspace = setup();
  const accepted = Array.from({ length: 28 }, (_, index) =>
    review(workspace, write(workspace, "Lesson " + index + "\u0001".repeat(408), "bytes-" + index)));
  const file = join(workspace, ".amc/memory/reasoning/native.md");
  const bytes = readFileSync(file);
  expect(bytes.length).toBeLessThanOrEqual(65536);
  expect(bytes.length).toBeGreaterThan(62000);
  expect(bytes.toString()).not.toContain(accepted[0]!.auditEventId);
  expect(bytes.toString()).toContain(accepted.at(-1)!.auditEventId);
  writeFileSync(file, "");
  refreshNativeMemory(workspace, "default");
  expect(readFileSync(file).equals(bytes)).toBe(true);
  review(workspace, accepted.at(-1)!.item, "reject");
  expect(searchNativeMemory(workspace, "default", "27", 1)).toEqual([]);
}, 120_000);

test("stale native removal cannot cancel a new review, and a rebuild never revives a withdrawn grant", () => {
  const workspace = setup();
  const first = review(workspace, write(workspace, "violet"));
  const next = review(workspace, first.item);
  const withdraw = (id: string) => removeNativeRecall(workspace, "default", first.item.memoryId, id, "owner-id");
  expect(() => withdraw(first.auditEventId)).toThrow(/no longer current/);
  expect(searchNativeMemory(workspace, "default", "violet", 1)[0]?.reviewEventId).toBe(next.auditEventId);
  const file = join(workspace, ".amc/memory/reasoning/native.md");
  const old = readFileSync(file);
  expect(withdraw(next.auditEventId).refreshed).toBe(true);
  expect(() => withdraw(next.auditEventId)).toThrow(/no longer current/);
  writeFileSync(file, old);
  expect(searchNativeMemory(workspace, "default", "violet", 1)).toEqual([]);
  refreshNativeMemory(workspace, "default");
  expect(readFileSync(file, "utf8")).not.toContain("violet");
});

test("the 33rd acceptance evicts the oldest summary, even if the newest is later rejected", () => {
  const workspace = setup();
  expect(NATIVE_MEMORY_LIMIT).toBe(32);
  const accepted = Array.from({ length: NATIVE_MEMORY_LIMIT + 1 }, (_, index) =>
    review(workspace, write(workspace, `Lesson code${index} for this workspace`, "run-" + index)));
  const file = join(workspace, ".amc/memory/reasoning/native.md");
  const text = readFileSync(file, "utf8");
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(65536);
  expect(text).not.toContain(accepted[0]!.auditEventId);
  expect(text).toContain(accepted[1]!.auditEventId);
  expect(searchNativeMemory(workspace, "default", "lesson", 3)).toHaveLength(3);
  review(workspace, accepted.at(-1)!.item, "reject");
  expect(searchNativeMemory(workspace, "default", "code0", 1)).toEqual([]);
}, 120_000);
