import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { startAcpStdio, type AcpStdioHandle } from "../src/acp/acpStdioMain.js";
import { projectSessionUpdates } from "../src/acp/acpProjection.js";
import { listRecords, RecordReader } from "../src/evidence/recordList.js";
import { openLedger } from "../src/ledger/ledger.js";
import { buildSessionExport } from "../src/observability/sessionExport.js";
import { renderSessionTranscript } from "../src/session/sessionTranscript.js";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { AI_COMPANIES, heardBy, NO_ANSWER, startAiCompanies, type AiCompany } from "./helpers/aiCompanies.js";

/** The real ACP runtime of each AI, its real request encoder and signed sessions. Only the companies' servers are stand-ins. */
interface Frame { readonly id?: number; readonly result?: Record<string, unknown>; readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown } }
const AMC = "dev.agentmaturity.amc";
let workspace: string, home: string, companies: Awaited<ReturnType<typeof startAiCompanies>>;
const handles: AcpStdioHandle[] = [];
beforeEach(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "acp-fork-words-fixture"); vi.stubEnv("AMC_SESSION_STORE", undefined); vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_WORDS_FIXTURE", "not-a-key");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-fork-words-"))); home = realpathSync(mkdtempSync(join(tmpdir(), "amc-fork-words-home-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  companies = await startAiCompanies();
});
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
  await companies.close(); lockVault(workspace);
  for (const path of [workspace, home]) rmSync(path, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function connect(providerId: AiCompany) {
  const stdin = new EventEmitter(), frames: Frame[] = [];
  const handle = startAcpStdio({ workspace, agentId: "default", providerId, model: "fixture-model", baseUrl: companies.baseUrl, systemPrompt: `Instructions for ${providerId}.`, tools: "none", maxTokens: 64,
    credentialsMode: "operator-only", credentialsHome: home, ...(providerId === "ollama" ? {} : { credential: "AMC_WORDS_FIXTURE" }), stdin,
    stdout: { write: bytes => { frames.push(...bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line) as Frame)); return true; } }, stderr: { write: () => true } });
  handles.push(handle);
  let sequence = 0;
  const call = async (method: string, params: unknown): Promise<Frame> => {
    const id = ++sequence;
    stdin.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    await vi.waitFor(() => expect(frames.find(frame => frame.id === id)).toBeDefined(), { timeout: 20_000, interval: 5 });
    return frames.find(frame => frame.id === id)!;
  };
  const meta = ((await call("initialize", { protocolVersion: 1, clientCapabilities: {} })).result!.agentCapabilities as { _meta: Record<string, Record<string, unknown>> })._meta[AMC]!;
  const say = async (sessionId: string, text: string): Promise<void> => {
    const { error } = await call("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    if (text === NO_ANSWER) expect(error).toBeDefined(); else expect(error).toBeUndefined();
  };
  const fork = (sessionId: string, words: unknown) => call("_amc/session/fork", { sessionId, cwd: workspace, mcpServers: [], _meta: { [AMC]: { words } } });
  return { call, say, fork, meta, open: async () => (await call("session/new", { cwd: workspace, mcpServers: [] })).result!.sessionId as string,
    release: (sessionId: string) => call("_amc/session/release", { sessionId }) };
}

describe("a chat goes on with another AI", () => {
  test.each(AI_COMPANIES)("that reads the earlier words as text, from %s to every AI", async from => {
    const old = await connect(from), parent = await old.open();
    await old.say(parent, "How do I water tomatoes?"); await old.say(parent, "And in winter?"); await old.say(parent, NO_ANSWER); await old.release(parent);
    const before = readNativeSessionEvents(workspace, parent);
    for (const to of AI_COMPANIES) {
      const next = await connect(to);
      expect(next.meta.forkWords).toBe("amc-fork-words-v1");
      const forked = await next.fork(parent, {});
      expect(forked.error).toBeUndefined();
      expect((forked.result!._meta as Record<string, unknown>)[AMC]).toMatchObject({ forkContext: "words", parentSession: { sessionId: parent } });
      const child = forked.result!.sessionId as string;
      await next.say(child, "Go on.");
      const { company, body } = companies.requests.at(-1)!;
      expect(company).toBe(to);
      expect(heardBy(body)).toEqual([{ role: "user", text: "How do I water tomatoes?" }, { role: "assistant", text: `Answer 1 from ${from}` },
        { role: "user", text: "And in winter?" }, { role: "assistant", text: `Answer 2 from ${from}` }, { role: "user", text: `${NO_ANSWER}\n\nGo on.` }]);
      expect(body).toContain(`Instructions for ${to}.`);
      expect(body).not.toMatch(/A thought of|bWFyaw|_mark/);
      if (to !== from) expect(body).not.toContain(`Instructions for ${from}.`);
      const rows = readNativeSessionEvents(workspace, child), answer = rows.filter(row => row.event_type === "turn/end").at(-1)!;
      expect(JSON.parse(answer.meta_json)).toMatchObject({ reason: "complete" });
      expect(deriveSessionRequests({ workspace, sessionId: child }).map(({ status, inconsistencies }) => ({ status, inconsistencies }))).toEqual([{ status: "reconstructed", inconsistencies: [] }]);
      await next.release(child);
    }
    expect(readNativeSessionEvents(workspace, parent)).toEqual(before);
  }, 240_000);
  test("200 KB of words reach every AI word for word, and every page and copy of the chat shows the words, not where they are kept", async () => {
    const words = Array.from({ length: 5000 }, (_, line) => `Line ${line}: the café opens at 8 o’clock.`).join("\n");
    expect(Buffer.byteLength(words)).toBeGreaterThan(200_000);
    for (const [index, from] of AI_COMPANIES.entries()) {
      const chat = await connect(from), id = await chat.open();
      await chat.say(id, words); await chat.say(id, "What is line 7?");
      for (const { company, body } of companies.requests.slice(-2)) { expect(company).toBe(from); expect(heardBy(body)[0]).toEqual({ role: "user", text: words }); }
      await chat.release(id);
      const rows = readNativeSessionEvents(workspace, id);
      expect(deriveSessionRequests({ workspace, sessionId: id }).map(({ status, inconsistencies }) => ({ status, inconsistencies })))
        .toEqual(Array.from({ length: 2 }, () => ({ status: "reconstructed", inconsistencies: [] })));
      const shown = projectSessionUpdates(workspace, rows, 0, { includeUser: true }).updates.filter(update => update.sessionUpdate === "user_message_chunk");
      expect(shown.map(update => (update.content as { text: string }).text)).toEqual([words, "What is line 7?"]);
      if (index) continue;
      const seen = renderSessionTranscript(workspace, rows, null);
      expect(seen.unreadable).toBe(0); expect(seen.lines.join("\n")).toContain("Line 4999: the café"); expect(seen.lines.join("\n")).not.toContain("amc-spill");
      const long = rows.find(row => row.event_type === "user/message" && row.meta_json.includes("amc-spill"))!;
      expect(buildSessionExport({ workspace, sessionId: id, includeContent: true, decryptContent: true }).content![long.id]).toMatchObject({ text: words, source: "spill", truncated: false });
      const ledger = openLedger(workspace, { readonly: true });
      try {
        const record = listRecords(new RecordReader(ledger, new Set(["OWNER"])), { limit: 200 }).records.find(item => item.id === long.id);
        expect(record).toMatchObject({ kind: "chat", strength: "said" }); expect(record!.sentence).not.toContain("AMC added");
      } finally { ledger.close(); }
      const next = await connect("ollama"), forked = await next.fork(id, {});
      expect(forked.error).toBeUndefined();
      const copy = forked.result!.sessionId as string;
      await next.say(copy, "Go on.");
      expect(heardBy(companies.requests.at(-1)!.body)[0]).toEqual({ role: "user", text: words });
      await next.release(copy);
    }
  }, 240_000);
});
