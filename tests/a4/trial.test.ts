import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { MODEL_PRICING } from "../../src/product/modelPricing.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, a4Workspace, A4Project, aspireAnswers } from "./a4Harness.js";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); cleanupGovernanceFixtures(); });

const trial = () => ({ expectedHeadSeq: 1, clientRequestId: randomUUID(), provider: "stub",
  connection: "sample", example: "Fictional support request 18. A hat has not arrived." });
const local = { local: true };

test("a review reproduces the saved task and example before any model call or change to the project", async () => {
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
  const { workspace, owner, alice } = a4Workspace();
  const project = await A4Project.create(workspace, owner);
  const path = project.path + "/trial/review";
  const body = trial();
  const review = (changes: object) => a4(workspace, owner, "POST", path, { ...body, ...changes }, local);
  expect((await review({ expectedHeadSeq: 0 })).body.code).toBe("A4_BRIEF_INCOMPLETE");
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
  body.expectedHeadSeq = project.head;
  const result = await review({});
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  const { prompt, systemPrompt, reviewDigest } = result.body.data!;
  for (const fragment of ["Refund helper", "support staff", "issue refunds", body.example]) expect(prompt).toContain(fragment);
  expect(systemPrompt).toContain("careful assistant");
  expect(systemPrompt).toContain("Only flag gaps that the job asks about");
  expect(systemPrompt).toContain("Keep the original units");
  expect(prompt).not.toMatch(/^Risk:|Governance:|^Industry Pack:/m);
  expect(prompt).not.toContain("median reply under one hour");
  expect(reviewDigest).toMatch(/^[a-f0-9]{64}$/);
  expect((await review({})).body.data!.reviewDigest).toBe(reviewDigest);
  expect((await review({ example: "Different fictional case." })).body.data!.reviewDigest).not.toBe(reviewDigest);
  expect((await review({ expectedHeadSeq: 0 })).body.code).toBe("A4_STALE_HEAD");
  expect((await a4(workspace, owner, "POST", path, body)).status).toBe(403);
  expect((await a4(workspace, alice, "POST", path, body, local)).status).toBe(403);
  expect((await a4(workspace, owner, "POST", path, body, { local: true, executionAllowed: false })).status).toBe(403);
  for (const invalid of [{ tools: "workspace" }, { model: "abc" }, { endpoint: "localhost" },
    { apiKey: "refused-in-review" }, { connection: "key" }, { provider: "anthropic", connection: "key" }]) {
    expect((await review(invalid)).status).toBe(400);
  }
  const cloud = await review({ provider: "anthropic", model: "example-model", connection: "key" });
  expect(cloud.status).toBe(200);
  expect(cloud.body.data!.pricing).toMatchObject({ status: "unknown", reason: "no-exact-rate" });
  expect(result.body.data!.pricing).toBeUndefined();
  const response = await review({ provider: "openai-responses", model: "gpt-5.4-mini", connection: "key" });
  expect(response.body.data!.pricing).toMatchObject({ status: "listed", asOf: "2026-12-14",
    source: "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    rates: [{ inputPer1kTokens: 0.00075, outputPer1kTokens: 0.0045 }] });
  expect(response.body.data!.priceDigest).toMatch(/^[a-f0-9]{64}$/);
  const otherProvider = await review({ provider: "openrouter", model: "gpt-5.4-mini", connection: "configured" });
  expect(otherProvider.body.data!.pricing).toMatchObject({ status: "unknown", reason: "no-exact-rate" });
  const run = (changes: object) => a4(workspace, owner, "POST", project.path + "/trial/run",
    { ...body, reviewDigest, confirmed: true, ...changes }, local);
  const listing = MODEL_PRICING["gpt-5.4-mini"]!;
  const price = listing.outputPer1kTokens;
  try {
    listing.outputPer1kTokens *= 2;
    // This refuses before checking for a key. No live API call or paid usage.
    const changed = await run({ provider: "openai-responses", model: "gpt-5.4-mini", connection: "key",
      reviewDigest: response.body.data!.reviewDigest });
    expect(changed.body.code).toBe("A4_REVIEW_CHANGED");
  } finally { listing.outputPer1kTokens = price; }
  expect((await run({ example: "Changed input" })).body.code).toBe("A4_REVIEW_CHANGED");
  expect((await run({ provider: "ollama", model: "local", connection: "local" })).body.code).toBe("A4_REVIEW_CHANGED");
  expect((await run({ confirmed: false })).status).toBe(400);
  expect((await run({ apiKey: "irrelevant-secret" })).status).toBe(400);
  expect((await project.get(owner)).body.data!.headSeq).toBe(project.head);
  expect(new NativeTaskDescriptors(workspace).list()).toEqual([]);
});

// Each of the 82 Codex desktop records signed by private build 35 stores this hash as requests[0].systemPromptSha256.
// The 11 approved local-model records of that build ran under their own instructions and carry other hashes. The
// context digest is the one that build-35 source produces for a workspace with no prompt pack or context plugin.
// A saved shortcut, a reviewer invitation and a kept pair of drafts all compare against that context, so new draft
// wording belongs in a new version of the binding, never in these lines.
const SIGNED_INSTRUCTIONS = "fdc0269dc83e2dc688ed038b326e98cedce6edf02ab07efbd25521be3bbaed90";
const SIGNED_CONTEXT = "054f02b4dd7fc2c8e237d82e5dda31d43c0983b00b01d9db0300e60d47b02015";

test("a new review gives the draft instructions that earlier signed desktop records are bound to", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const project = await A4Project.create(workspace, owner);
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
  const result = await a4(workspace, owner, "POST", project.path + "/trial/review", { ...trial(), expectedHeadSeq: project.head }, local);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  const { systemPrompt, contextDigest } = result.body.data!;
  expect({ instructions: sha256Hex(systemPrompt as string), contextDigest })
    .toEqual({ instructions: SIGNED_INSTRUCTIONS, contextDigest: SIGNED_CONTEXT });
});

test("Industry Pack answers may strengthen the risk controls but may not downgrade them or change station", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const path = "/api/v1/a4/projects";
  const pack = ((await a4(workspace, owner, "GET", "/api/v1/a4/starters")).body.data!.starters as
    { id: string; riskTier: string; stationId: string }[]).find(item => item.riskTier === "high")!;
  const made = await a4(workspace, owner, "POST", path, { clientRequestId: randomUUID(), name: "Pack trial", expertise: "novice", packId: pack.id });
  const project = new A4Project(workspace, made.body.data!.projectId as string, owner);
  const save = (changes: object) => project.post(owner, "/stages/aspire/answers", { answers: aspireAnswers(
    { governance: "regulated", riskTier: "high", stations: [pack.stationId], ...changes }) });
  for (const changes of [{ riskTier: "low", governance: "standard" }, { governance: "standard" }, { stations: [] }]) {
    expect((await save(changes)).body.code).toBe("A4_PACK_FLOOR");
  }
  expect((await save({ riskTier: "critical" })).status).toBeLessThan(300);
  const result = await a4(workspace, owner, "POST", project.path + "/trial/review", { ...trial(), expectedHeadSeq: project.head }, local);
  expect(result.body.data!.industryPack).toMatchObject({ id: pack.id });
  expect(result.body.data!.controls).toMatchObject({ riskTier: "critical", governance: "regulated" });
  expect(result.body.data!.prompt).not.toContain("critical");
  await project.ok(owner, "/hold", { reason: "Owner paused testing" });
  expect((await a4(workspace, owner, "POST", project.path + "/trial/review",
    { ...trial(), expectedHeadSeq: project.head }, local)).status).toBeGreaterThanOrEqual(400);
});

test("listing local models only reads the selected fixed loopback inventory without sending a key or prompt", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ data: [
    { id: "qwen2.5-1.5b-instruct" }, { id: "qwen2.5-1.5b-instruct" }, { id: "bad value" }, { id: "http://localhost" }] }))
    .mockResolvedValueOnce(Response.json({ models: [{ name: "llama3.2:latest" }] }));
  const path = "/api/v1/a4/connections/local-models";
  const list = (body: object) => a4(workspace, owner, "POST", path, body, local);
  expect((await list({ provider: "openai" })).status).toBe(400);
  expect((await list({ provider: "ollama", baseUrl: "https://example.com" })).status).toBe(400);
  expect((await a4(workspace, owner, "POST", path, { provider: "ollama" })).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  expect((await list({ provider: "llamacpp" })).body.data).toMatchObject({ models: ["qwen2.5-1.5b-instruct"] });
  expect((await list({ provider: "ollama" })).body.data).toMatchObject({ models: ["llama3.2:latest"] });
  expect(fetcher.mock.calls.map(args => args[0])).toEqual(["http://127.0.0.1:9931/v1/models", "http://127.0.0.1:11434/api/tags"]);
  for (const [, init] of fetcher.mock.calls) {
    expect(init?.redirect).toBe("error");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  }
});
