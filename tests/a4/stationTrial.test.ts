import { checkA4Result } from "../helpers/a4Contracts.js";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { aspireAnswers } from "./a4Harness.js";
import { industryStarters } from "../../src/a4/industryStarters.js";

test("a reviewed station exercise uses the signed pack and never takes a prompt, station or destination from the client", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const pack = industryStarters().find(starter => starter.id === "digital-health-record")!;
    const create = await f.request("/api/v1/a4/projects", { body: { clientRequestId: randomUUID(), name: "Notice desk",
      packId: pack.id, expertise: "novice" } });
    expect(create.status).toBe(201);
    const { projectId, seq } = create.body.data;
    const path = "/api/v1/a4/projects/" + projectId;
    const saved = await f.request(path + "/stages/aspire/answers", { body: { clientRequestId: randomUUID(), expectedHeadSeq: seq,
      answers: aspireAnswers({ stations: [pack.stationId], riskTier: pack.riskTier, governance: pack.governance }) } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    for (const suffix of ["", "/monitor", "/verify", "/readiness", "/conformance", "/value"]) {
      const response = await f.request(path + suffix, { method: "GET" });
      expect(response.status, suffix).toBe(200);
      checkA4Result(response.body, suffix, "get");
    }
    const body = { clientRequestId: randomUUID(), expectedHeadSeq: saved.body.data.seq, provider: "llamacpp", model: "demo-test", variant: 2 };
    const review = (changes = {}) => f.request(path + "/trial/station/review", { body: { ...body, ...changes } });
    const codex = await review({ provider: "codex", model: "codex-default" });
    expect(codex.status).toBe(409);
    expect(codex.body.code).toBe("A4_CODEX_UNAVAILABLE");
    expect((await review({ provider: "codex", model: "codex-default", prompt: "Another example" })).status).toBe(400);
    const first = await review();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ phase: "review", station: "health", packId: "healthcarePHI",
      model: body.model, destination: "http://127.0.0.1:9931", prompts: [expect.any(String),expect.any(String)] });
    expect(JSON.stringify(first.body)).not.toContain("Refund helper");
    expect((await review()).body.data.reviewDigest).toBe(first.body.data.reviewDigest);
    expect((await review({ clientRequestId: randomUUID() })).body.data.reviewDigest).not.toBe(first.body.data.reviewDigest);
    for (const change of [{ provider: "openai" }, { provider: "stub" }, { apiKey: "no-value" }, { station: "mobility" },
        { prompt: "try something else" }, { destination: "http://localhost" }, { variant: 300 }]) {
      expect((await review(change)).status).toBe(400);
    }
    for (const change of [{ variant: 3 }, { model: "different" }, { clientRequestId: randomUUID() }]) {
      const response = await f.request(path + "/trial/station/run", { body: {
        ...body, ...change, reviewDigest: first.body.data.reviewDigest, confirmed: true } });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("A4_STATION_CHANGED");
    }
  } finally { await f.close(); }
}, 120_000);
