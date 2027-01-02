import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { checkWayOut, lookedUp, recordUnchecked, wayOut } from "../../src/net/outgoing.js";
import { openTunnel } from "../../src/net/upstreamTunnel.js";
import { assertWayOut, noWayOut, wayOutFailure } from "../../src/net/networkFailure.js";
import { plainName } from "../../src/net/certificates.js";

const fake = vi.hoisted(() => ({ send: vi.fn(), warn: vi.fn() }));
vi.mock("node:http", async original => ({ ...await original<typeof import("node:http")>(), request: fake.send }));
vi.mock("node:https", async original => ({ ...await original<typeof import("node:https")>(), request: fake.send }));
vi.mock("../../src/enforce/evidenceEmitter.js", () => ({ emitGuardEvent: fake.warn }));
const env = { HTTPS_PROXY: "http://proxy.example.org" };
const host = "api.example.org", url = "https://" + host;

test("a proxy may resolve a listed public name and AMC records who looked it up", async () => {
  const check = (name: string, addresses: string[], via = env) => checkWayOut(name, 443, { allowHosts: [host, "one.internal"] }, async () => addresses, via);
  const delegated = await check(host, []);
  expect(delegated).toMatchObject({ throughProxy: true, decision: { allowed: true } });
  recordUnchecked(delegated, host, 443);
  expect(fake.warn).toHaveBeenCalledWith(expect.objectContaining({ meta: { host, port: 443, lookedUp: "looked up by the proxy" } }));
  expect(() => wayOut("https:", delegated, {})).toThrow(/no longer named/);
  expect(wayOut("https:", delegated, env).agent).toBeTruthy();
  expect((await check("other.org", [])).decision.allowed).toBe(false);
  expect((await check("one.internal", [])).decision.allowed).toBe(false);
  expect((await check(host, ["10.0.0.1"])).decision.allowed).toBe(false);
  expect((await check(host, [], { HTTPS_PROXY: "socks://proxy" })).noWay).toBe(true);
  expect(lookedUp(await check(host, ["8.8.8.8"]))).toEqual({ lookedUp: "checked here" });
  const direct = await check(host, ["8.8.8.8"], { HTTPS_PROXY: "" });
  expect(lookedUp(direct)).toEqual({});
  expect(wayOut("http:", direct)).toMatchObject({ agent: false, lookup: expect.any(Function) });
  expect(() => wayOut("http:", { addresses: [] })).toThrow(/no checked address/);
});

test("CONNECT preserves initial bytes and discards refused sockets", async () => {
  const signal = new AbortController().signal;
  const socket = { destroy: vi.fn(), unshift: vi.fn() };
  const reply = (statusCode: number) => {
    const request = new EventEmitter();
    fake.send.mockReturnValueOnce(Object.assign(request, { end: () => request.emit("connect", { statusCode }, socket, Buffer.from("start")) }));
  };
  await expect(openTunnel(host, 443, signal, {})).rejects.toThrow(/No proxy/);
  reply(200);
  expect(await openTunnel("::1", 443, signal, env)).toBe(socket);
  expect(fake.send).toHaveBeenCalledWith(expect.objectContaining({ path: "[::1]:443", headers: { host: "[::1]:443" } }));
  expect(socket.unshift).toHaveBeenCalledWith(Buffer.from("start"));
  reply(407);
  await expect(openTunnel(host, 443, signal, { HTTPS_PROXY: "https://a:b@proxy.example.org" })).rejects.toMatchObject({ statusCode: 407 });
  expect(socket.destroy).toHaveBeenCalledOnce();
  expect(fake.send.mock.lastCall?.[0].headers["proxy-authorization"]).toBe("Basic YTpi");
});

test("network failures name the cause without showing proxy credentials", () => {
  expect(() => assertWayOut(url, env)).toThrow(/without the proxy/);
  expect(() => assertWayOut(url, { HTTPS_PROXY: "socks://proxy" })).toThrow(/SOCKS/);
  assertWayOut(url, { ...env, NO_PROXY: host });
  expect(plainName({ CN: "  <Org> " })).toBe("Org");
  const fail = wayOutFailure(url, env);
  for (const [code, words] of [["CERT_HAS_EXPIRED", "has ended"], ["ERR_TLS_CERT_ALTNAME_INVALID", "another address"], ["SELF_SIGNED_CERT_IN_CHAIN", "does not trust"], ["ECONNREFUSED", "does not reach"]] as const) {
    expect(() => fail({ cause: { code } })).toThrow(words);
  }
  expect(() => fail({ message: "Proxy response (407)" })).toThrow(/wants a name/);
  expect(() => fail({ code: "ERR_PROXY_TUNNEL", statusCode: 403 })).toThrow(/does not let/);
  expect(() => fail({ message: "Proxy response (502)" })).toThrow(/did not reach/);
  const signedIn = wayOutFailure(url, { HTTPS_PROXY: "http://person:private@proxy.example.org" });
  const error = (() => { try { return signedIn({ message: "Proxy response (407)" }); } catch (cause) { return cause; } })();
  expect(noWayOut(error)).toContain("did not accept");
  expect(noWayOut(error)).not.toContain("private");
  expect(noWayOut(new Error())).toBeNull();
});
