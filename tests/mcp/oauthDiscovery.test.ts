import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { covers, discoverNativeMcpAuthorizationServer, discoverNativeMcpProtectedResource, nativeMcpOAuthChallenge,
  nativeMcpOAuthFetch, nativeMcpOAuthNetwork, nativeMcpOAuthUrl, nativeMcpScopes } from "../../src/mcp/oauth/discovery.js";

const io = vi.hoisted(() => ({ check: vi.fn(), record: vi.fn(), fetch: vi.fn(), egress: vi.fn() }));
vi.mock("../../src/net/outgoing.js", () => ({ checkWayOut: io.check, recordUnchecked: io.record }));
vi.mock("../../src/residency/checkEgress.js", () => ({ checkScopedEgress: io.egress }));

const endpoint = new URL("https://notes.example/team/mcp");
const network = nativeMcpOAuthNetwork(endpoint, { workspace: "ws" });
const get = () => nativeMcpOAuthFetch(endpoint, {}, 5000, network);
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", io.fetch);
  io.check.mockResolvedValue({ addresses: ["8.8.8.8"], decision: { allowed: true } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("a private address in a mixed answer, a failed lookup or a missing proxy stops discovery", async () => {
  vi.stubEnv("NODE_USE_ENV_PROXY", "");
  io.check.mockResolvedValueOnce({ addresses: ["8.8.8.8", "10.0.0.4"], decision: { allowed: true } })
    .mockRejectedValueOnce(new Error("resolver unavailable"))
    .mockResolvedValueOnce({ throughProxy: true, addresses: [], decision: { allowed: true } });
  for (let i = 0; i < 3; i++) await expect(get()).rejects.toThrow(/non-public/);
  expect(io.fetch).not.toHaveBeenCalled();
});

test("a proxy lookup gets a record and the workspace can still refuse it", async () => {
  vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  const proxy = { addresses: [], decision: { allowed: true }, throughProxy: true };
  io.check.mockResolvedValue(proxy);
  io.egress.mockImplementationOnce(() => { throw new Error("workspace refusal"); });
  await expect(get()).rejects.toThrow("workspace refusal");
  expect(io.record).toHaveBeenCalledWith(proxy, "notes.example", 443, "ws");
  expect(io.fetch).not.toHaveBeenCalled();
  io.fetch.mockResolvedValueOnce(Response.json({ name: "notes" }));
  expect(await get()).toMatchObject({ status: 200, body: { name: "notes" } });
  expect(io.fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ credentials: "omit", redirect: "manual", cache: "no-store" }));
});

test("discovery bounds both declared bytes and actual UTF-8 and refuses unreadable replies", async () => {
  const used = new Response("{}");
  await used.text();
  io.fetch.mockResolvedValueOnce(new Response("{}", { headers: { "content-length": "65537" } }))
    .mockResolvedValueOnce(new Response("é".repeat(32769))).mockResolvedValueOnce(used)
    .mockResolvedValueOnce(new Response("private details")).mockRejectedValueOnce(new Error("private failure"));
  await expect(get()).rejects.toThrow(/size limit/);
  await expect(get()).rejects.toThrow(/size limit/);
  await expect(get()).rejects.toThrow(/could not be read/);
  await expect(get()).rejects.toThrow(/not JSON/);
  await expect(get()).rejects.toThrow(/failed or timed out/);
});

test("a resource covers only its own origin and complete path segments", () => {
  expect(covers(endpoint, endpoint.origin + "/team/")).toBe(true);
  for (const resource of [undefined, "broken", endpoint.origin + "/tea", endpoint.href + "?q=1", "https://other.example/team"]) {
    expect(covers(endpoint, resource)).toBe(false);
  }
  expect(() => nativeMcpOAuthUrl("https://user@notes.example/token", false)).toThrow(/refused/);
  expect(nativeMcpScopes("read read write")).toEqual(["read", "write"]);
  expect(nativeMcpScopes(["read", "two words"])).toBeUndefined();
});

test("absent metadata stops at the standard fallback addresses", async () => {
  io.fetch.mockImplementation(async () => new Response(null, { status: 404 }));
  await expect(discoverNativeMcpProtectedResource(endpoint, {}, 5000, network)).rejects.toThrow(/not found/);
  await expect(discoverNativeMcpAuthorizationServer(endpoint.origin, network, 5000)).rejects.toThrow(/not found/);
  await expect(discoverNativeMcpAuthorizationServer(endpoint.href + "?a=1", network, 5000)).rejects.toThrow(/query/);
  expect(io.fetch.mock.calls.map(([url]) => url.pathname)).toEqual([
    "/.well-known/oauth-protected-resource/team/mcp", "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"
  ]);
});

test("only an authentication challenge supplies scopes", async () => {
  const headers = { "www-authenticate": 'Bearer error="insufficient_scope", scope="read write"' };
  io.fetch.mockResolvedValueOnce(new Response(null, { headers }))
    .mockResolvedValueOnce(new Response(null, { status: 403, headers }))
    .mockRejectedValueOnce(new Error("private failure"));
  expect(await nativeMcpOAuthChallenge(endpoint, 5000)).toEqual({});
  expect(await nativeMcpOAuthChallenge(endpoint, 5000)).toEqual({ scopes: ["read", "write"], error: "insufficient_scope" });
  await expect(nativeMcpOAuthChallenge(endpoint, 5000)).rejects.toThrow(/challenge request failed/);
});
