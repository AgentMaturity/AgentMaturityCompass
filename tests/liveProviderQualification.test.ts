import { describe, expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { chatSse } from "./helpers/fixtureProviderHarness.js";
import { bodyFromChunks } from "../src/llm/adapter/transport.js";
import { providerToolWireName } from "../src/llm/request/providerToolNames.js";
import { canaryBudget, qualify, renderLiveMatrix } from "../scripts/live-provider-qualification.js";

const now = Date.parse("2026-12-13T14:00:00.000Z");
const valid = { model: "test-model", ceilingMicroUsd: 5, expiresAt: "2026-12-14T00:00:00.000Z" };

describe("live route qualification boundaries", () => {
  test("the native request path counts the retry, never contacts a real model and omits key material", async () => {
    const home = mkdtempSync(join(tmpdir(), "amc-qualification-home-"));
    vi.stubEnv("AMC_HOME", home);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(home, "checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
    const responses = [chatSse({ text: "ready" }), chatSse({ text: "invalid" }),
      chatSse({ tool: { id: "call_ok", name: providerToolWireName("amc_output"), args: '{"ready":true}' } })];
    const secret = randomUUID();
    try {
      const rows = await qualify({ openai: { ...valid, expiresAt: new Date(Date.now() + 60000).toISOString() } },
        { openai: secret }, 15, Date.now(), async request => {
          expect(request.headers.authorization).toBe("Bearer " + secret);
          expect(request.redirect).toBe("error");
          return { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([responses.shift()!]) };
        });
      expect(rows.find(row => row.route === "openai")).toMatchObject({ result: "pass", attempts: 3,
        text: "verified", structured: "valid", structuredAttempts: 2 });
      expect(renderLiveMatrix(rows)).toContain("| verified | valid | 2 |");
      expect(JSON.stringify(rows)).not.toContain(secret);
      expect(responses).toHaveLength(0);
    } finally { vi.unstubAllEnvs(); }
  }, 60000);
  test.each([
    { replies: ["Goodbye"], text: "different-reply", structured: "not-run", attempts: 1 },
    { replies: ["ready" + " ".repeat(80) + "extra text"], text: "different-reply", structured: "not-run", attempts: 1 },
    { replies: ["ready", "unusable", "unusable twice"], text: "verified", structured: "invalid-output", attempts: 3 },
    { replies: ["ready", false], text: "verified", structured: "wrong-value", attempts: 2 }
  ])("a failed live check records the stage and no raw reply ($structured)", async ({ replies, text, structured, attempts }) => {
    const home = mkdtempSync(join(tmpdir(), "amc-check-stages-"));
    vi.stubEnv("AMC_HOME", home);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(home, "checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
    try {
      let sent = 0;
      const rows = await qualify({ llamacpp: { ...valid, expiresAt: new Date(Date.now() + 120_000).toISOString() } }, {}, 15,
        Date.now(), async () => {
          const reply = replies[sent++];
          const sse = typeof reply === "string" ? chatSse({ text: reply }) :
            chatSse({ tool: { id: "call_value", name: providerToolWireName("amc_output"), args: '{"ready":false}' } });
          return { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([sse]) };
        });
      expect(rows.find(row => row.route === "llamacpp")).toMatchObject({ result: "fail", text, structured, attempts, structuredAttempts: attempts - 1 });
      expect(sent).toBe(attempts);
      expect(JSON.stringify(rows) + renderLiveMatrix(rows)).not.toMatch(/Goodbye|unusable|call_value|extra text/);
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);

  test("missing keys fail closed on every paid route without transport or secret output", async () => {
    const rows = await qualify({ openai: valid }, {}, 10, now, async () => { throw Error("unexpected transport"); });
    expect(rows).toHaveLength(17);
    expect(rows.every(row => row.result === "fail")).toBe(true);
    expect(rows.find(row => row.route === "openai")).toMatchObject({ reason: "missing-key", attempts: 0 });
    expect(JSON.stringify(rows)).not.toContain("test-model");
    expect(renderLiveMatrix(rows, now)).toContain("openai | fail");
    const inconsistent = rows.map(row => row.route === "openai" ? { ...row, result: "pass" as const, reason: "verified" as const } : row);
    expect(() => renderLiveMatrix(inconsistent, now)).toThrow(/inconsistent/i);
    expect(() => renderLiveMatrix(rows.slice(1), now)).toThrow();
    expect(() => renderLiveMatrix(rows, now + 8 * 86400000)).toThrow();
  });

  test("admission is cumulative across retries, rejects expired ceilings and cannot be redirected", () => {
    const admit = canaryBudget(10);
    const request = { url: "https://api.openai.com/v1/chat/completions", body: Buffer.from("{}") };
    expect(() => admit(valid, "https://other.test", request, now)).toThrow();
    expect(() => admit(valid, "https://api.openai.com", request, now + 86400000)).toThrow();
    expect(() => admit(valid, "https://api.openai.com", { ...request, body: Buffer.alloc(65537) }, now)).toThrow();
    expect(admit(valid, "https://api.openai.com", request, now)).toBe(5);
    expect(admit(valid, "https://api.openai.com", request, now)).toBe(10);
    expect(() => admit(valid, "https://api.openai.com", request, now)).toThrow();
    expect(() => canaryBudget(-1)).toThrow();
  });

  test("the recorded ACP boundary stays visible to readers", () => {
    const doc = readFileSync("docs/ACP_DELEGATES.md", "utf8");
    expect(doc).toContain("Agent Maturity Compass 1.2.0 ACP agent");
    expect(doc).toContain("stub model");
    expect(doc).toContain("end_turn");
    const record = JSON.parse(readFileSync("qualification/2026-12-14-acp-opencode/receipt.json", "utf8"));
    expect(record).toMatchObject({ agent: "opencode", result: "pass", promptSent: true, stopReason: "end_turn",
      answerCorrect: true, protocolError: false, auditOK: true, displayOK: true, verified: true, pin: "files",
      rows: ["ACP_HOSTS_SIGNED", "ACP_DELEGATE_STARTED", "ACP_DELEGATE_STOPPED"] });
    expect(doc).toContain("OpenCode " + record.version);
    expect(doc).toContain(record.revision.slice(0, 9));
    expect(doc).not.toMatch(/not been run against any real external ACP agent|only by compiling/);
  });
});
