import { beforeEach, expect, test, vi } from "vitest";
import { SEARCH_COST, searchesUsd } from "../src/budgets/searchCost.js";
import { readSearch, searchQuestion } from "../src/llm/web/searchQuestion.js";
import type { EvidenceEvent } from "../src/types.js";
import { companySearch } from "../src/tools/companySearch.js";
import type { WebSearchProviderRequest } from "../src/tools/builtin/webSearchTool.js";
import { searchState, searchForAgents, testSearch, NO_SERVICE } from "../src/tools/webSearchService.js";
const fake = vi.hoisted(() => ({ send: vi.fn(), ordinary: vi.fn(), month: vi.fn(), agent: vi.fn(), budget: vi.fn(), service: "", origins: new Set<string>(), get: vi.fn(), audit: vi.fn() }));
vi.mock("../src/llm/workspaceAis.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/workspaceAis.js")>(), readAis: () => ({ file: { ais: { search: { service: fake.service, results: 2, wait: 7, never: ["closed.org"] } } } }),
  ownPlace: () => null, agentKeyName: fake.agent, searchOrigin: (url: string) => new URL(url).origin }));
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

vi.mock("../src/llm/companyRequest.js", async original => ({ ...await original<typeof import("../src/llm/companyRequest.js")>(), askCompany: fake.send }));
vi.mock("../src/llm/companyKeys.js", async original => ({ ...await original<typeof import("../src/llm/companyKeys.js")>(), assertRulesHere: vi.fn() }));
vi.mock("../src/budgets/budgets.js", async original => ({ ...await original<typeof import("../src/budgets/budgets.js")>(), evaluateBudgetStatus: fake.budget }));
vi.mock("../src/studio/regulatedWorkspace.js", async original => ({ ...await original<typeof import("../src/studio/regulatedWorkspace.js")>(), ordinaryWorkspace: fake.ordinary }));
vi.mock("../src/studio/personMonth.js", async original => ({ ...await original<typeof import("../src/studio/personMonth.js")>(), assertMonthHas: fake.month }));
vi.mock("../src/sandbox/commitName.js", async original => ({ ...await original<typeof import("../src/sandbox/commitName.js")>(), personOfChat: () => "person" }));

const secret = "fictional-search-value", query = "When does the library open?", source = { title: "Library", url: "https://library.example.org/hours" };
const usage = { input_tokens: 1000, output_tokens: 100 };
const answer = {
  openai: { usage, output: [{ type: "web_search_call", action: { sources: [source, { url: "https://closed.org/info" }, { url: source.url + "/" + secret }] } },
    { type: "message", content: [{ text: "At nine.", annotations: [{ ...source, type: "url_citation", start_index: 0 }] }] }] },
  anthropic: { usage, content: [{ type: "web_search_tool_result", content: [{ ...source, type: "web_search_result" }] },
    { citations: [{ ...source, type: "web_search_result_location", cited_text: "At nine." }] }] }
};
const allowed = { ok: true, budgetConfigValid: true, nativeAdmissionPolicy: { costLimit: "disabled" } };
function paid(company = "openai") {
  fake.service = company;
  fake.budget.mockReturnValue(allowed);
  fake.ordinary.mockReturnValue(true);
  fake.agent.mockReturnValue(null);
  const resolve = vi.fn((): string | null => secret), keys = vi.fn(() => ({ resolve, locked: null }));
  const provider = companySearch("project", "agent", keys)!;
  const bills: number[] = [];
  const ask: WebSearchProviderRequest["ask"] = async (url, most, send) => {
    expect(new URL(url).origin).toBe(provider.origin);
    expect(most).toBe(0.02);
    const result = await send(64000);
    bills.push(result.usd ?? most);
    return result;
  };
  return { keys, resolve, bills, provider, run: (signal?: AbortSignal) => provider.search({ query, limit: 5, get: fake.get, ask, signal }) };
}

test.each(["openai", "anthropic"] as const)("%s receives one search and returns a cited page and the cost", async company => {
  const search = paid(company);
  expect(searchState("project").problem).toContain("signed rules");
  fake.origins.add(search.provider.origin);
  expect(searchState("project").problem).toBe("");
  fake.send.mockResolvedValueOnce(Response.json(answer[company]));
  const pages = await search.run();
  expect(pages).toEqual([{ ...source, snippet: "At nine." }]);
  expect(search.bills[0]).toBeCloseTo(0.01015, 7);
  const [, id, url, init] = fake.send.mock.calls[0]!;
  expect(id).toBe(company);
  expect(url).toBe(search.provider.origin + (company === "openai" ? "/v1/responses" : "/v1/messages"));
  expect(init.headers).toMatchObject(company === "openai" ? { authorization: "Bearer " + secret } : { "x-api-key": secret });
  expect(JSON.parse(init.body)).toMatchObject(company === "openai" ? { input: query, max_tool_calls: 1, store: false } : { messages: [{ role: "user", content: query }], tools: [{ max_uses: 1 }] });
  expect(JSON.stringify([init.body, pages, fake.audit.mock.calls])).not.toContain(secret);
});

test.each([
  [401, "unauthorized", "did not accept"], [402, "billing", "no money"], [400, "web_search", "did not allow"],
  [403, "denied", "does not let"], [404, "missing", "no longer offers"], [429, "busy", "too many requests"], [503, "down", "503"],
  [200, "unknown", "form that AMC does not know"]
] as const)("a %i response explains %s and the agent can search again", async (status, reason, words) => {
  const search = paid();
  fake.send.mockResolvedValueOnce(new Response(reason + secret, { status })).mockResolvedValueOnce(Response.json(answer.openai));
  const first = search.run();
  await expect(first).rejects.toThrow(words);
  await expect(first).rejects.not.toThrow(secret);
  expect(search.bills).toEqual([status === 200 ? 0.02 : 0]);
  expect(await search.run()).toHaveLength(1);
  expect(search.keys).toHaveBeenCalledTimes(2);
});

test("an agent with its own key stops at a missing key and reads it afresh for the next search", async () => {
  const search = paid();
  fake.agent.mockReturnValue("SHOP_KEY");
  search.resolve.mockReturnValueOnce(null);
  await expect(search.run()).rejects.toThrow("SHOP_KEY");
  expect(fake.send).not.toHaveBeenCalled();
  fake.send.mockResolvedValueOnce(Response.json(answer.openai));
  await search.run();
  expect(search.keys).toHaveBeenCalledTimes(2);
});

test("a regulated project, a dollar rule and a spent month each stop the search before a key is read", async () => {
  const search = paid();
  fake.ordinary.mockReturnValueOnce(false);
  await expect(search.run()).rejects.toThrow("regulated");
  fake.budget.mockReturnValueOnce({ ...allowed, nativeAdmissionPolicy: { costLimit: "hard" } });
  await expect(search.run()).rejects.toThrow("count dollars");
  fake.month.mockImplementationOnce(() => { throw new Error("Month limit"); });
  await expect(search.run()).rejects.toThrow("Month limit");
  fake.service = "anthropic";
  await expect(search.run()).rejects.toThrow("changed");
  expect(search.keys).not.toHaveBeenCalled();
  expect(fake.send).not.toHaveBeenCalled();
});

test("an unanswered search and a cancellation each leave the next search available", async () => {
  const search = paid();
  fake.send.mockRejectedValueOnce(new Error(secret)).mockRejectedValueOnce(new Error(secret)).mockResolvedValueOnce(Response.json(answer.openai));
  await expect(search.run()).rejects.toThrow("No answer");
  await expect(search.run(AbortSignal.abort())).rejects.toThrow("Somebody stopped");
  expect(await search.run()).toHaveLength(1);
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
