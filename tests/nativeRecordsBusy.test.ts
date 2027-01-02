import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { createAcpConnection } from "../src/acp/acpConnection.js";
import { liveNativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";
import * as admission from "../src/budgets/nativeBudgetAdmission.js";
import { reportRecordsBusy } from "../src/cli/agentLoopContinuityOptions.js";
import { openLedger } from "../src/ledger/ledger.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { AMCNativeRefusedError } from "../src/sdk/nativeAgentErrors.js";
import { SessionService } from "../src/session/sessionService.js";
import { nativeTurnFailureWords, nativeUpdateStartupRefusal } from "../src/studio/nativeResidency.js";
import { whyNoAnswer } from "../src/setup/nativeChatFailure.js";
import { localVaultPassphrasePath } from "../src/vault/localPassphrase.js";
import { askFolder } from "./helpers/askFolder.js";

const CLI = resolve("dist/cli.js");
const busy = (code = "SQLITE_BUSY") => Object.assign(new Error("database is locked at /private/records"), { code });
const explanation = "Another program is writing to this folder's records.";
const nothing = "AMC sent nothing to an AI.";
const retry = "Try again";
const perhaps = "Your question may already have gone to the AI. Look on the page Evidence first.";

describe("questions while another writer holds the records", () => {
  const here = askFolder();

  test("amc ask reports that a busy start sent nothing", async () => {
    const holder = openLedger(here.folder);
    try {
      holder.db.exec("BEGIN IMMEDIATE");
      const result = await here.ask("Hello", { json: true, tools: "none" });
      expect(result.code).toBe(1);
      expect(here.ai.sent).toHaveLength(0);
      const problem = (JSON.parse(result.out) as { refusal: string }).refusal;
      expect(problem).toContain(explanation);
      expect(problem).toContain(nothing);
      expect(problem).toContain(retry);
    } finally { if (holder.db.inTransaction) holder.db.exec("ROLLBACK"); holder.close(); }
  }, 60_000);

  test("a busy start with a requested answer shape uses the same refusal", async () => {
    const shape = join(here.folder, "answer.json");
    writeFileSync(shape, JSON.stringify({ type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false }));
    vi.spyOn(SessionService.prototype, "open").mockImplementationOnce(() => { throw busy(); });
    const result = await here.ask("Hello", { shape });
    expect(result.code).toBe(1);
    expect(result.errors).toContain(nothing);
    expect(result.errors).toContain(explanation);
    expect(here.ai.sent).toHaveLength(0);
  }, 60_000);

  test("the built runtime tells the SDK why it cannot start a chat", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim());
    const client = await AMCNativeClient.start({ workspace: here.folder, provider: "stub", tools: "none", command: [process.execPath, CLI] });
    try {
      const holder = openLedger(here.folder);
      try {
        holder.db.exec("BEGIN IMMEDIATE");
        await expect(client.newSession()).rejects.toMatchObject({
          message: expect.stringContaining(nothing), data: { code: "AMC_RECORDS_BUSY_BEFORE_SEND" }
        });
      } finally { if (holder.db.inTransaction) holder.db.exec("ROLLBACK"); holder.close(); }
      expect((await client.newSession()).sessionId).toMatch(/\S/);
    } finally { await client.close(); }
  }, 60_000);

  test("amc ask distinguishes busy admission from a budget refusal", async () => {
    vi.spyOn(admission, "reserveNativeModelBudget").mockImplementationOnce(() => { throw busy("SQLITE_LOCKED_SHAREDCACHE"); });
    const result = await here.ask("Hello", { tools: "none" });
    expect(here.ai.sent).toHaveLength(0);
    expect(result.code).toBe(1);
    expect(result.errors).toContain(explanation);
    expect(result.errors).toContain(retry);
    expect(result.errors).toContain(nothing);
    expect(result.errors).not.toContain(perhaps);
    expect(result.errors).not.toContain("/private");
  }, 60_000);

  test("a busy step after a tool call keeps the earlier send clear", async () => {
    here.ai.replies = [() => {
      vi.spyOn(admission, "reserveNativeModelBudget").mockImplementationOnce(() => { throw busy(); });
      return { tool: "fs.read", input: { path: "notes.txt" } };
    }];
    const result = await here.ask("Read the notes.");
    expect(here.ai.sent).toHaveLength(1);
    expect(result.code).toBe(1);
    expect(result.errors).toContain(explanation);
    expect(result.errors).toContain(perhaps);
    expect(result.errors).not.toMatch(/nothing|no question|not sent|private/i);
  }, 60_000);

  test("amc ask describes a busy write after the answer arrives", async () => {
    here.ai.replies = [() => {
      vi.spyOn(SessionService.prototype, "recordRequestOutcome").mockImplementationOnce(() => { throw busy(); });
      return "OK";
    }];
    const result = await here.ask("Hello", { tools: "none" });
    expect(here.ai.sent).toHaveLength(1);
    expect(result.code).toBe(1);
    expect(result.errors).toContain(explanation);
    expect(result.errors).toContain(retry);
    expect(result.errors).not.toMatch(/nothing|no question|not sent|private/i);
  }, 60_000);
});

test.each(["SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_BUSY_SNAPSHOT", "SQLITE_LOCKED_VTAB"])("live guidance for %s is fixed", code => {
  expect(liveNativeFailureGuidance(busy(code))).toMatchObject({ code: "AMC_RECORDS_BUSY", summary: expect.stringContaining(explanation) });
});

test("the terminal run names the lock in JSON and only says nothing went out before the first request", () => {
  const lines: string[] = [], io = { log: (line: string) => { lines.push(line); }, error: vi.fn(), fail: vi.fn() };
  expect(reportRecordsBusy(io, busy(), true, true)).toBe(true);
  expect(JSON.parse(lines[0]!)).toMatchObject({ ok: false, refused: { summary: expect.stringContaining(nothing) } });
  expect(reportRecordsBusy(io, busy(), false, true)).toBe(true);
  expect(lines[1]).not.toContain(nothing);
  expect(lines[1]).toContain(retry);
  expect(reportRecordsBusy(io, busy("SQLITE_IOERR"), true, true)).toBe(false);
  expect(io.fail).toHaveBeenCalledTimes(2);
});

test("an exception message alone cannot select busy guidance", () => {
  expect(liveNativeFailureGuidance(busy("SQLITE_ERROR")).code).toBe("UNKNOWN");
  expect(liveNativeFailureGuidance(new Error("SQLITE_BUSY")).code).toBe("UNKNOWN");
});

test("the terminal chat and page can explain a busy turn even without a saved diagnostic", () => {
  const words = whyNoAnswer({ driverStatus: "idle", endings: [{ reason: "error", turn: 1 }], assistantText: [], sessionId: "chat" }, 1, "AMC_RECORDS_BUSY");
  expect(words).toContain(explanation);
  expect(words).toContain(perhaps);
  expect(words).toContain(retry);
  expect(words).not.toContain(nothing);
  const error = new AMCNativeRefusedError(-32603, "the turn did not complete", { failureCodes: ["AUTH", "AMC_RECORDS_BUSY"] });
  expect(nativeTurnFailureWords(error)).toBe(words);
});

test.each(["session/new", "session/prompt"])("the SDK and page share the busy reply for %s", async method => {
  const frame = await new Promise<Buffer>(resolve => {
    const connection = createAcpConnection({ write: resolve, handlers: {
      request: async () => { throw busy(); }, notification: () => undefined
    } });
    connection.ingest(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }) + "\n"));
  });
  const { error } = JSON.parse(frame.toString()) as { error: { code: number; message: string; data: unknown } };
  const received = new AMCNativeRefusedError(error.code, error.message, error.data);
  const start = method === "session/new";
  const words = start ? (nativeUpdateStartupRefusal(received) as Error).message : nativeTurnFailureWords(received);
  for (const message of [error.message, words]) {
    expect(message).toContain(explanation);
    expect(message).toContain(retry);
    expect(message.includes(nothing)).toBe(start);
    expect(message).not.toContain("private");
  }
});
