import http from "node:http";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleRequest, computeQuickScore, createApiServer, drainApiServer } from "../api/index.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import { getRapidQuestions, scoreRapidAssessment } from "../src/diagnostic/rapidQuickscore.js";
import { getAllQuestions, scoreFullDiagnostic } from "../src/diagnostic/fullDiagnostic.js";
import { listAssurancePacks } from "../src/assurance/packs/index.js";
import { listIndustryPacks } from "../src/domains/industryPacks.js";

const server = http.createServer(handleRequest);
let origin: string;
beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing API listen address");
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

describe("standalone API compatibility and readiness", () => {
  it("scores real bank IDs with the CLI survey math, without promoting answers to observed levels", async () => {
    for (const [rapid, points] of [[true, 5], [false, 5], [true, 0], [false, 0], [true, 1], [false, 1]] as const) {
      const responses = Object.fromEntries((rapid ? getRapidQuestions() : getAllQuestions()).map(q => [q.id, points]));
      const result = rapid ? scoreRapidAssessment(responses) : scoreFullDiagnostic(responses, 0);
      // One connection for each request: the scoring above can outlast an idle connection.
      const r = await fetch(origin + "/api/quickscore", { method: "POST", headers: { connection: "close" }, body: JSON.stringify({ responses, mode: rapid ? "rapid" : "full" }) });
      const data = await r.json();
      expect(r.status).toBe(200);
      expect(data.composite).toBe(points * 20);
      expect(data.composite).toBe(result.percentage);
      const cli = spawnSync(process.execPath, [resolve("dist/cli.js"), "quickscore", ...(rapid ? ["--rapid"] : []),
        "--answers", JSON.stringify(responses), "--json"], { cwd: tmpdir(), encoding: "utf8", timeout: 30000 });
      expect(cli.status, cli.stderr).toBe(0);
      const score = JSON.parse(cli.stdout);
      expect(data.composite).toBe(score.percentage);
      expect(data.level).toBe(score.preliminaryLevel ?? score.overallLevel);
      expect(data.level).toBe(points ? "L1" : "L0");
      expect(data.level).toBe("preliminaryLevel" in result ? result.preliminaryLevel : result.overallLevel);
      expect(data.evidenceVerified).toBe(false);
      for (const row of Object.values(data.dimensions) as { level: string }[]) expect(row.level).toBe(points ? "L1" : "L0");
    }
  }, 180000);
  it("reports actual catalogs/version rather than stale hardcoded counts", async () => {
    const response = await fetch(`${origin}/api/health`);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      status: "ok", version: JSON.parse(readFileSync("package.json", "utf8")).version,
      questions: questionBank.length, assurancePacks: listAssurancePacks().length,
      sectorPacks: listIndustryPacks().length, moduleInventoryBasis: "compiled_js_files"
    });
    expect(body.modules).toBeGreaterThan(0);
  });
  it("drains an admitted request before stopping", async () => {
    const instance = createApiServer();
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") throw new Error("Missing listen address");
    const admitted = new Promise<void>(resolve => instance.once("request", () => resolve()));
    const req = http.request({ host: "127.0.0.1", port: address.port, method: "POST", path: "/api/quickscore",
      headers: { connection: "close" } });
    const result = new Promise<number | undefined>((resolve, reject) => {
      req.on("response", res => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject);
    });
    req.write('{"responses":');
    await admitted;
    const drained = drainApiServer(instance);
    expect(instance.listening).toBe(false);
    req.end('{"AMC-1.1":3}}');
    expect(await result).toBe(200);
    await drained;
  });
  it("preserves numeric scoring/clamping and identifies self-reported results", async () => {
    const input = { agentId: "legacy", responses: { "SO-01": 10, "SK-01": -1, "unrecognized": 5 } };
    const expected = computeQuickScore(input);
    const response = await fetch(`${origin}/api/quickscore`, { method: "POST", body: JSON.stringify(input) });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ...expected, timestamp: expect.any(String), composite: 20,
      assessmentBasis: "self_reported", evidenceVerified: false, version: "2.0.0" });
    expect(body.dimensions["Strategic Agent Operations"].score).toBe(100);
    expect(body.dimensions.Skills.score).toBe(0);
  });
  it("refuses invalid response types without returning a fake numeric score", async () => {
    // JSON can overflow a number without containing a nonnumeric value.
    const overflow = await fetch(`${origin}/api/quickscore`, {
      method: "POST", body: '{"responses":{"SO-01":1e999}}'
    });
    expect(overflow.status).toBe(400);
    for (const responses of [null, [], {}, { "typo": 4 }, { "AMC-unknown": 5 }, { "SO-01": "not-a-level" }]) {
      const response = await fetch(`${origin}/api/quickscore`, {
        method: "POST", body: JSON.stringify({ agentId: "invalid", responses })
      });
      expect(response.status).toBe(400);
      expect(await response.json()).not.toHaveProperty("composite");
    }
  });
  it("bounds the quickscore body and remains usable after rejection", async () => {
    const response = await fetch(`${origin}/api/quickscore`, {
      method: "POST", body: JSON.stringify({ agentId: "large", metadata: { description: "x".repeat(1_048_576) } })
    });
    expect(response.status).toBe(413);
    expect((await fetch(`${origin}/api/health`)).status).toBe(200);
  });
  it("does not trust malformed Host values for routing", async () => {
    let receivedHost: string | undefined;
    server.once("request", request => { receivedHost = request.headers.host; });
    const response = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      // Fetch may replace forbidden Host headers; send the actual wire value.
      const request = http.get(`${origin}/api/health`, { headers: { Host: "[" } }, incoming => {
        let body = "";
        incoming.setEncoding("utf8");
        incoming.on("data", chunk => { body += chunk; });
        incoming.on("error", reject);
        incoming.on("end", () => resolve({ status: incoming.statusCode, body }));
      });
      request.on("error", reject);
      request.setTimeout(5000, () => request.destroy(new Error("Host probe timed out")));
    });
    expect(receivedHost).toBe("[");
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).status).toBe("ok");
  });
  it("preserves catalog access, badge, discovery and unknown-route behavior", async () => {
    // Industry Packs are free: access answers with no price and no checkout (tests/industryPacksHostedApi.test.ts).
    const access = await fetch(`${origin}/api/industry-packs/access`, { signal: AbortSignal.timeout(5000) });
    expect(access.status).toBe(200);
    expect(await access.json()).toMatchObject({ priceUsdMonthly: "0.00", checkoutUrl: null, checkoutAvailable: false });
    const badge = await fetch(`${origin}/api/badge/legacy`);
    expect(badge.status).toBe(404);
    expect(await badge.text()).not.toContain("<svg");
    expect((await fetch(`${origin}/api`)).status).toBe(200);
    expect((await fetch(`${origin}/missing`)).status).toBe(404);
  });
});
