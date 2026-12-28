import { beforeEach, expect, test, vi } from "vitest";
import { searchState, searchForAgents, testSearch, NO_SERVICE } from "../src/tools/webSearchService.js";
const fake = vi.hoisted(() => ({ service: "", origins: new Set<string>(), get: vi.fn(), audit: vi.fn() }));
vi.mock("../src/llm/workspaceAis.js", () => ({ readAis: () => ({ file: { ais: { search: { service: fake.service, results: 2, wait: 7, never: ["closed.org"] } } } }),
  searchOrigin: (url: string) => new URL(url).origin }));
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
