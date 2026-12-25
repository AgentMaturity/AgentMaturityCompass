/** Drives serveTracePromptPlayground on a loopback server (port 0) with a fixed signed-span source. */
import { createServer, request, type Server } from "node:http";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PERSONA_REFUSAL_TEXT, personaDigest } from "../../src/evolve/evolvePatch.js";
import { serveTracePromptPlayground } from "../../src/studio/tracePromptPlayground.js";
import type { ProjectedSpan } from "../../src/watch/traceProjection.js";

const span: ProjectedSpan = {
  schema: "amc.trace-projection/v1", agentId: "agent<a>", projectId: "support", workspaceId: "ws", leaseId: "lease&1",
  policySha256: "a".repeat(64), traceId: "1".repeat(32), spanId: "2".repeat(16), parentSpanId: null, kind: "LLM", status: "ok",
  transportKind: null, inputTokens: null, outputTokens: null, reportedTotalTokens: null, observedMs: 1, endMs: 2,
  trafficClass: "unclassified", eventId: "ev1", eventHash: "h", payloadSha256: "p", sessionId: "s", receivedMs: 3, trustTier: "SELF_REPORTED",
};

let server: Server;
let base = "";
let workspace = "";
let available = true;
let rechecks = 0;
let failRecheckAt = 0;
beforeAll(async () => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-playground-")));
  server = createServer((req, res) => {
    serveTracePromptPlayground(req, res, workspace, "csrf\"token", () => (available ? span : null), () => {
      rechecks++;
      if (failRecheckAt && rechecks >= failRecheckAt) throw new Error("Grant revoked.");
    }).catch((error: Error) => { res.writeHead(500, { "Content-Type": "text/plain" }).end(error.message); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.close();
  await once(server, "close");
  rmSync(workspace, { recursive: true, force: true });
});
beforeEach(() => { available = true; rechecks = 0; failRecheckAt = 0; });

const post = (body: unknown, type = "application/json") =>
  fetch(base + "/trace-playground", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });
const compare = async (body: unknown) => { const res = await post(body); return { status: res.status, body: await res.json() as Record<string, unknown> }; };

describe("GET", () => {
  it("renders the escaped source page under a strict CSP after rechecking the grant twice", async () => {
    const res = await fetch(base + "/trace-playground");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("form-action 'none'");
    const html = await res.text();
    expect(html).toContain('data-csrf="csrf&quot;token"');
    expect(html).toContain("support / agent&lt;a&gt; / span " + "2".repeat(16));
    expect(html).toContain("sourceLease=lease%261");
    expect(html).toContain('href="prompt-stages?agent=agent%3Ca%3E&amp;project=support"');
    expect(rechecks).toBe(2);
  });

  it("answers 404 when the selected span is unavailable", async () => {
    available = false;
    const res = await fetch(base + "/trace-playground");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Selected span unavailable." });
  });
});

describe("POST comparison", () => {
  it("renders both templates with variables and reports the first changed line and digest", async () => {
    const result = await compare({ baseline: "line one\r\nHello {{who}}", candidate: "line one\nHi {{who}}", variables: { who: "support" } });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ baseline: "line one\nHello support", candidate: "line one\nHi support", firstChangedLine: 2,
      candidateSha256: personaDigest("line one\nHi support") });
    expect(rechecks).toBe(2);
  });

  it("returns no changed line for an empty baseline or an identical candidate", async () => {
    expect((await compare({ baseline: "", candidate: "Be brief.", variables: {} })).body).toMatchObject({ baseline: null, firstChangedLine: null });
    expect((await compare({ baseline: "Be brief.", candidate: "Be brief.", variables: {} })).body).toMatchObject({ firstChangedLine: null });
    expect((await compare({ baseline: "a", candidate: "a\nb", variables: {} })).body).toMatchObject({ firstChangedLine: 2 });
  });

  it("refuses unknown variables, nested references, oversized output and refused personas with 422", async () => {
    const missing = await compare({ baseline: "", candidate: "Hi {{who}}", variables: {} });
    expect(missing.status).toBe(422);
    expect(typeof missing.body.error).toBe("string");
    const nested = await compare({ baseline: "", candidate: "Hi {{who}}", variables: { who: "{{other}}" } });
    expect(nested).toEqual({ status: 422, body: { error: "Remove nested variable references before exporting the rendered persona." } });
    const big = await compare({ baseline: "", candidate: "{{a}}{{a}}{{a}}", variables: { a: "x".repeat(1024) } });
    expect(big.status).toBe(200);
    const huge = await compare({ baseline: "", candidate: "{{a}}".repeat(17) + "x".repeat(200), variables: { a: "x".repeat(1000) } });
    expect(huge).toEqual({ status: 422, body: { error: "A rendered persona must fit in 16 KiB." } });
    const blank = await compare({ baseline: "", candidate: "   ", variables: {} });
    expect(blank).toEqual({ status: 422, body: { error: PERSONA_REFUSAL_TEXT["persona-empty"] } });
    const task = await compare({ baseline: "", candidate: "Use {{taskDir}} please", variables: {} });
    expect(task.status).toBe(422);
  });

  it("refuses a non-JSON type, malformed JSON, invalid fields and an oversized body", async () => {
    expect((await post("{}", "text/plain")).status).toBe(415);
    const bad = await post("{nope");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Invalid JSON." });
    const fields = await compare({ baseline: "", candidate: "", variables: {} });
    expect(fields).toEqual({ status: 422, body: { error: "Supply bounded templates and up to 32 named string variables." } });
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => ["v" + i, "x"]));
    expect((await compare({ baseline: "", candidate: "x", variables: many })).status).toBe(422);
    expect((await compare({ baseline: "", candidate: "x", variables: {}, extra: 1 })).status).toBe(422);
    const status = await new Promise<number>((done, fail) => {
      const req = request(base + "/trace-playground", { method: "POST", headers: { "content-type": "application/json; charset=utf-8" } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end(Buffer.alloc(321 * 1024, 0x20));
    });
    expect(status).toBe(413);
    expect(rechecks).toBe(0);
  });

  it("propagates a grant revoked after the comparison instead of answering", async () => {
    failRecheckAt = 2;
    const res = await post({ baseline: "", candidate: "Be brief.", variables: {} });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Grant revoked.");
  });
});
