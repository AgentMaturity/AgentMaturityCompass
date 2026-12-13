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
      expect(rows.find(row => row.route === "openai")).toMatchObject({ result: "pass", attempts: 3 });
      expect(JSON.stringify(rows)).not.toContain(secret);
      expect(responses).toHaveLength(0);
    } finally { vi.unstubAllEnvs(); }
  }, 60000);
  test("missing keys fail closed on every paid route without transport or secret output", async () => {
    const rows = await qualify({ openai: valid }, {}, 10, now, async () => { throw Error("unexpected transport"); });
    expect(rows).toHaveLength(17);
    expect(rows.every(row => row.result === "fail")).toBe(true);
    expect(rows.find(row => row.route === "openai")).toMatchObject({ reason: "missing-key", attempts: 0 });
    expect(JSON.stringify(rows)).not.toContain("test-model");
    expect(renderLiveMatrix(rows, now)).toContain("openai | fail");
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
  });
});
