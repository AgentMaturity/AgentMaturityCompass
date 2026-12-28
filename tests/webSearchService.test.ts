import { beforeEach, expect, test, vi } from "vitest";
import { SEARCH_COST, searchesUsd } from "../src/budgets/searchCost.js";
import { readSearch, searchQuestion } from "../src/llm/web/searchQuestion.js";
import type { EvidenceEvent } from "../src/types.js";
import { searchState, searchForAgents, testSearch, NO_SERVICE } from "../src/tools/webSearchService.js";
const fake = vi.hoisted(() => ({ service: "", origins: new Set<string>(), get: vi.fn(), audit: vi.fn() }));
vi.mock("../src/llm/workspaceAis.js", async original => ({
  ...await original<typeof import("../src/llm/workspaceAis.js")>(),
  readAis: () => ({ file: { ais: { search: { service: fake.service, results: 2, wait: 7, never: ["closed.org"] } } } })
}));
vi.mock("../src/tools/builtin/nativeToolBreadth/governedFetch.js", () => ({ governedGet: fake.get }));
vi.mock("../src/tools/builtin/nativeToolBreadth/originPolicy.js", async original => ({
  ...await original<typeof import("../src/tools/builtin/nativeToolBreadth/originPolicy.js")>(), loadOriginPolicy: () => ({ origins: fake.origins })
}));
vi.mock("../src/ops/audit.js", () => ({ appendOpsAuditEvent: fake.audit }));
beforeEach(() => { fake.service = ""; fake.origins.clear(); vi.clearAllMocks(); });
const service = "https://search.example.org";
const person = { person: "operator", agentId: "agent" };

test("search needs both an owner selection and a signed grant, and respects later revocation", async () => {
  expect(await testSearch("project", person)).toEqual({ ok: false, words: NO_SERVICE });
  fake.service = service;
  expect(searchState("project").problem).toMatch(/signed rules/);
  fake.origins.add(service);
  const provider = searchForAgents("project")!;
  const results = ["bad", "file:///local", "https://sub.closed.org", "https://open.org"].map(url => ({ url }));
  const get = vi.fn(async () => ({ status: 200, contentType: "application/json", body: JSON.stringify({ results }) }));
  const request = { query: "example", limit: 2, get };
  expect(await provider.search(request)).toMatchObject([{ url: "https://open.org/" }]);
  fake.service = "";
  await expect(provider.search(request)).rejects.toThrow(/changed/);
  expect(get).toHaveBeenCalledTimes(1);
});

test("a test search records the destination and explains failures without quoting server messages", async () => {
  fake.service = service;
  fake.origins.add(service);
  fake.get.mockImplementationOnce(({ recordEgress }) => {
    recordEgress({ host: "search.example.org", port: 443, decision: "allow" });
    return { status: 200, contentType: "application/json", body: Buffer.from('{"results":[]}') };
  });
  expect(await testSearch("project", person)).toMatchObject({ ok: true, words: expect.stringContaining("found nothing") });
  expect(fake.audit.mock.lastCall?.[0]).toMatchObject({ auditType: "SEARCH_TESTED", subjectId: "search.example.org" });
  fake.get.mockRejectedValueOnce(new Error("HTTP 403 confidential"));
  expect(await testSearch("project", person)).toMatchObject({ ok: false, words: expect.stringContaining("refuses") });
  fake.get.mockRejectedValueOnce(new Error("confidential"));
  expect((await testSearch("project", person)).words).not.toContain("confidential");
});

test("company searches carry the site exclusions and count the price of one search", () => {
  const key = "synthetic-search-value", closed = ["closed.org"];
  for (const company of ["openai", "anthropic"] as const) {
    const { body } = searchQuestion(company, key, "example", 2, closed);
    expect(body).not.toContain(key);
    expect(JSON.parse(body)).toMatchObject(company === "openai"
      ? { input: "example", max_tool_calls: 1, tools: [{ filters: { blocked_domains: closed } }] }
      : { messages: [{ role: "user", content: "example" }], tools: [{ max_uses: 1, blocked_domains: closed }] });
    const usage = { input_tokens: 1000, output_tokens: 200 };
    const answer = company === "openai" ? { output: [{ type: "web_search_call", status: "completed" }] }
      : { content: [{ type: "web_search_tool_result", content: [] }] };
    expect(readSearch(company, JSON.stringify({ ...answer, usage }), key)?.usd).toBeCloseTo(0.0102, 8);
    expect(readSearch(company, JSON.stringify(answer), key)?.usd).toBeNull();
    expect(readSearch(company, "{}", key)).toBeNull();
  }
});

test("each search counts once at its ceiling until its own price is recorded", () => {
  const row = (session: string, token: string, request: number, usd: number, auditType = "NATIVE_WEB_EGRESS"): EvidenceEvent => ({
    id: token, ts: 10, session_id: session, runtime: "amc", event_type: "audit", payload_path: null, payload_inline: null,
    payload_sha256: "", meta_json: JSON.stringify({ token, request, auditType, usd }), prev_event_hash: "", event_hash: "", writer_sig: ""
  });
  const mine = (id: string) => id === "chat";
  const rows = [row("chat", "a", 1, 0.02), row("chat", "b", 1, 0.02), row("chat", "a", 2, 0.02), row("other", "a", 1, 0.02)];
  expect(searchesUsd(rows, mine)).toBeCloseTo(0.06);
  const paid = row("chat", "a", 1, 0.012, SEARCH_COST);
  expect(searchesUsd([...rows, paid, paid, row("chat", "b", 1, 0, SEARCH_COST)], mine)).toBeCloseTo(0.032, 8);
  expect(searchesUsd(rows, mine, 11)).toBe(0);
  expect(() => searchesUsd([row("chat", "a", 1, -1)], mine)).toThrow(/price/);
});
