import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { rootCertificates } from "node:tls";
import { afterEach, expect, test, vi } from "vitest";
import { macNetwork } from "../../src/net/macNetwork.js";
import { tryWayOut } from "../../src/net/tryWayOut.js";
import { openedBy, trustFor } from "../../src/net/certificates.js";

const fake = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn(), check: vi.fn(), request: vi.fn(), trust: vi.fn() }));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawn: fake.spawn, execFile: fake.execFile }));
vi.mock("node:https", async original => ({ ...await original<typeof import("node:https")>(), request: fake.request }));
vi.mock("node:tls", async original => {
  const tls = await original<typeof import("node:tls")>();
  return { ...tls, default: { ...tls, getCACertificates: () => [], setDefaultCACertificates: fake.trust } };
});
vi.mock("../../src/llm/companyRequest.js", () => ({ assertMayAsk: fake.check }));
vi.mock("../../src/llm/companyKeys.js", () => ({ notAllowed: () => ({ words: "Workspace refused" }) }));
vi.mock("../../src/llm/workspaceAis.js", () => ({ placeOf: () => ({ baseUrl: "https://api.example.org/v1" }) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("Mac proxy settings prefer HTTPS, omit network ranges and flag automatic setup", async () => {
  const original = process.platform;
  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fake.execFile.mockImplementationOnce((_file, _args, _options, done) => done(null, { stdout: [
      "  HTTPEnable : 1", "  HTTPProxy : other", "  HTTPSEnable : 1", "  HTTPSProxy : proxy", "  HTTPSPort : 9000",
      "  ExceptionsList : <array> {", "    0 : *.internal", "    1 : 10.0.0.0/8", "  }", "  ProxyAutoDiscoveryEnable : 1"
    ].join("\n") }));
    expect(await macNetwork()).toEqual({ proxy: "http://proxy:9000", direct: ["*.internal"], script: true });
    fake.execFile.mockImplementationOnce((_file, _args, _options, done) => done(new Error("unavailable")));
    expect(await macNetwork()).toBeNull();
    Object.defineProperty(process, "platform", { value: "linux" });
    expect(await macNetwork()).toBeNull();
  } finally { Object.defineProperty(process, "platform", { value: original }); }
});

test("the probe sends just network settings and the origin, and explains a private issuer", async () => {
  const env = { HTTPS_PROXY: "http://proxy.example.org", OTHER: "private" };
  const attempt = () => tryWayOut("workspace", "openai", env, ["cert"]);
  fake.check.mockImplementationOnce(() => { throw new Error(); });
  expect((await attempt()).words).toBe("Workspace refused");
  expect((await tryWayOut("workspace", "openai", { HTTPS_PROXY: "socks://proxy" }, [])).works).toBe(false);
  expect(fake.spawn).not.toHaveBeenCalled();
  const child = new EventEmitter(), stdout = new EventEmitter(), stdin = new EventEmitter();
  const reply = (data: string) => fake.spawn.mockReturnValueOnce(Object.assign(child, { stdout, stdin: Object.assign(stdin, {
    end: (text: string) => {
      expect(text).toBe("cert");
      stdin.emit("error", new Error("closed"));
      stdout.emit("data", Buffer.from(data));
      child.emit("close");
    }
  }) }));
  reply('{"reached":true,"opened":"Office"}');
  expect(await attempt()).toMatchObject({ works: true, opened: expect.stringContaining("Office"), words: expect.stringContaining("through proxy.example.org") });
  expect(fake.spawn.mock.lastCall?.[1].at(-1)).toBe("https://api.example.org");
  expect(fake.spawn.mock.lastCall?.[2].env.OTHER).toBeUndefined();
  reply("invalid");
  expect((await attempt()).words).toContain("did not reach");
  reply('{"reached":false,"words":"Offline"}');
  expect((await attempt()).words).toBe("Offline");
});

test("a public root has no private issuer label", async () => {
  const response = { socket: { getPeerCertificate: () => ({ raw: Buffer.from(rootCertificates[0]!) }) }, destroy: vi.fn() };
  fake.request.mockImplementationOnce((_url, _opts, callback) => Object.assign(new EventEmitter(), { end: () => callback(response) }));
  trustFor("https://example.org");
  expect(await openedBy("https://example.org")).toBeNull();
  expect(response.destroy).toHaveBeenCalled();
  expect(await openedBy("http://localhost")).toBeNull();
});

test.each([true, false])("the isolated probe reports reachability %s without following redirects", async reached => {
  vi.resetModules();
  const fetch = vi.fn();
  if (reached) {
    fetch.mockResolvedValue(new Response(null, { status: 401 }));
    fake.request.mockImplementationOnce(() => {
      const request = new EventEmitter();
      return Object.assign(request, { end: () => request.emit("error", new Error("no issuer")) });
    });
  } else fetch.mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!, argv = process.argv;
  try {
    process.argv = reached ? ["node", "probe", "https://example.org"] : ["node", "probe"];
    Object.defineProperty(process, "stdin", { configurable: true, value: Readable.from([rootCertificates[0]!]) });
    await import("../../src/net/tryNetwork.js");
    expect(fetch).toHaveBeenCalledWith(reached ? "https://example.org/" : "/", expect.objectContaining({ method: "HEAD", redirect: "manual" }));
    expect(JSON.parse(log.mock.lastCall![0])).toMatchObject(reached ? { reached, opened: null } : { reached });
    expect(fake.trust).toHaveBeenCalled();
  } finally { Object.defineProperty(process, "stdin", stdin); process.argv = argv; }
});
