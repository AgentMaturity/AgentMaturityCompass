/** /compact sends a copy of the words, including answers the open chat has already shortened. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));

import { inspectSessionCompaction } from "../src/session/sessionCompactionWorkflow.js";
import { SessionService } from "../src/session/sessionService.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
const questions = Array.from({ length: 10 }, (_, i) => `Invoice number ${i + 1}?`);

function shortenedTwice(project: string): void {
  const chat = new SessionService(project);
  chat.open({ sessionId: "old", agentId: "default", harnessVersion: "recorded", compositionDigest: "composition", policyDigest: "policy" });
  let ids: string[] = [];
  for (const [i, words] of questions.entries()) {
    chat.startTurn({ trigger: "user" }); chat.startStep();
    ids.push(chat.recordUserMessage(words).eventId);
    ids.push(chat.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn",
      content: `Reply ${i + 1} ${"value ".repeat(900)}` }).eventId);
    chat.endStep({ stopReason: "end_turn", usage: null }); chat.endTurn({ reason: "complete" }); chat.sealTurn();
    if (i === 2 || i === 5) {
      chat.compactSurfaceRange({ originEventIds: ids, replacement: `Paid through invoice ${i + 1}.`, summaryRole: "user", reason: "Keep the amounts" });
      ids = [];
    }
  }
  chat.releaseWithoutClosing();
}

test.each([true, false])("/compact asks Ollama at most twice after two earlier short forms (size known %s)", async known => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-compact-"))), project = join(root, "project"), home = join(root, "home");
  const sent: string[] = [], room = 8192, limit = 4 * room;
  const ai = createServer((request, response) => {
    if (request.url !== "/api/chat") { response.writeHead(200, { "content-type": "application/json" }); response.end("{}"); return; }
    let body = "";
    request.setEncoding("utf8").on("data", (text: string) => { body += text; }).on("end", () => {
      sent.push(body);
      const tokens = Math.ceil(Buffer.byteLength(body) / 4);
      if (tokens > room) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: `request (${tokens} tokens) exceeds the available context size (${room} tokens), try increasing it` }));
        return;
      }
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(JSON.stringify({ model: "desk", created_at: new Date().toISOString(), message: { role: "assistant", content: "Keep the total." },
        done: true, done_reason: "stop", prompt_eval_count: tokens, eval_count: 5 }) + "\n");
    });
  });
  const { execArgv, argv } = process;
  try {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "this-test-only"); vi.stubEnv("AMC_HOME", home);
    initWorkspace({ workspacePath: project, trustBoundaryMode: "isolated" }); trustFolderForTest(project);
    shortenedTwice(project);
    const before = inspectSessionCompaction(project, "old");
    expect(before.entries.filter(entry => entry.role === "assistant")).toHaveLength(4);
    await new Promise<void>(ready => { ai.listen(0, "127.0.0.1", ready); });
    process.execArgv = []; process.argv = [process.execPath, resolve("dist/cli.js")];
    const answer = await talk(runNativeInteractiveSession, { project, home }, known ? ["/compact", "n"] : ["/compact"], {
      provider: "ollama", model: "desk", session: "old", baseUrl: `http://127.0.0.1:${(ai.address() as AddressInfo).port}`,
      ...(known ? { contextWindow: String(room) } : {})
    });
    expect(sent.length, answer.problems.join(" ")).toBe(2);
    expect(Buffer.byteLength(sent[0]!)).toBeGreaterThan(limit);
    expect(sent[0]!.match(/Reply \d+ value/g)).toHaveLength(10);
    for (const request of sent) {
      expect(request).toContain("Write a handoff");
      expect(JSON.parse(request).options.num_ctx).toBe(known ? room : undefined);
      for (const question of questions) expect(request).toContain(question);
    }
    expect(sent[1]).not.toContain("Reply 1 value");
    expect(sent[1]).toContain("Reply 10 value");
    if (known) {
      expect(Buffer.byteLength(sent[1]!)).toBeLessThan(limit);
      expect(answer.problems).toEqual([]);
      expect(answer.said).toContain("without 6 earlier answers");
      expect(answer.said).toContain("Keep the total.");
    } else {
      expect(Buffer.byteLength(sent[1]!)).toBeGreaterThan(limit);
      expect(answer.problems.join(" ")).toContain("ai.memory-size");
      expect(answer.prompts.join(" ")).not.toContain("Go on with this");
    }
    expect(inspectSessionCompaction(project, "old").headEventHash).toBe(before.headEventHash);
  } finally {
    process.execArgv = execArgv; process.argv = argv; ai.closeAllConnections(); ai.close();
    vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
