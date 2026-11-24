import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { enableLanMode, loadLanMode, verifyLanModeSignature } from "../src/pairing/lanMode.js";
import { ipAllowedByCidrs } from "../src/gateway/server.js";
import { PROXY_TRUST_REFUSAL, PUBLIC_BIND_REFUSAL } from "../src/studio/listenPolicy.js";
import * as studio from "../src/studio/studioSupervisor.js";
import * as lifecycle from "../src/studio/studioLifecycle.js";
import { initWorkspace } from "../src/workspace.js";

// LIVE-RUNTIME-03: the signed LAN bind, port and allow list apply when the variables are unset, loopback is always
// admitted, and a public bind open to every address is refused before anything listens or opens a ledger session.
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-lan-allow-"));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

function status(port: number, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: "/healthz", headers: { connection: "close", ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolvePromise(res.statusCode ?? 0));
    });
    req.on("error", rejectPromise);
    req.end();
  });
}

function openSessions(dir: string): number {
  const db = new Database(join(dir, ".amc", "evidence.sqlite"), { readonly: true });
  try {
    return (db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE ended_ts IS NULL").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

const others = { gatewayPort: 0, proxyPort: 0, dashboardPort: 0, metricsPort: 0 };

function startOnSignedPort(dir: string, env: Record<string, string>) {
  enableLanMode({ workspace: dir, bind: "127.0.0.1", port: 0, allowedCIDRs: ["10.9.0.0/16"] });
  return studio.runStudioForeground({ workspace: dir, env, trustedProxyHops: 1, ...others });
}

describe("signed LAN allow list", () => {
  test("hands the signed ephemeral port to Studio without opening a probe socket", async () => {
    const dir = workspace();
    const stop = new Error("stop at Studio startup");
    const start = vi.spyOn(studio, "runStudioForeground").mockRejectedValue(stop);
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(() => { throw new Error("port probe before Studio"); });
    await expect(startOnSignedPort(dir, {})).rejects.toBe(stop);
    expect(listen).not.toHaveBeenCalled();
    expect(verifyLanModeSignature(dir).valid).toBe(true);
    expect(loadLanMode(dir).port).toBe(0);
    expect(start.mock.calls[0]?.[0].apiPort).toBeUndefined();
  });

  test("applies with the variables unset, binds the signed port, and always admits loopback", async () => {
    const dir = workspace();
    // The loopback test client plays the reverse proxy, so it is named as one (SR-1).
    const listen = vi.spyOn(lifecycle, "listenOnPolicyPort");
    const runtime = await startOnSignedPort(dir, { AMC_TRUSTED_PROXY_CIDRS: "127.0.0.1/32" });
    try {
      expect(listen).toHaveBeenCalledWith(expect.objectContaining({ label: "Studio API", port: 0, source: "the signed LAN config" }));
      const lanPort = runtime.state.apiPort;
      expect(lanPort, "the OS assigned the requested ephemeral port").toBeGreaterThan(0);
      expect(await status(lanPort), "loopback is admitted although the signed list omits it").toBe(200);
      expect(await status(lanPort, { "x-forwarded-for": "10.9.1.2" })).toBe(200);
      expect(await status(lanPort, { "x-forwarded-for": "192.0.2.9" })).toBe(403);
    } finally {
      await runtime.stop();
    }
  }, 120_000);

  test("a set AMC_ALLOWED_CIDRS replaces the signed list", async () => {
    const dir = workspace();
    const runtime = await startOnSignedPort(dir, { AMC_ALLOWED_CIDRS: "192.0.2.0/24", AMC_TRUSTED_PROXY_CIDRS: "127.0.0.1/32" });
    try {
      expect(await status(runtime.state.apiPort, { "x-forwarded-for": "10.9.1.2" })).toBe(403);
      expect(await status(runtime.state.apiPort, { "x-forwarded-for": "192.0.2.9" })).toBe(200);
    } finally {
      await runtime.stop();
    }
  }, 120_000);
});

describe("proxy hops with no named proxy", () => {
  // SR-1: the allow list used to vouch for proxies; with it no longer doing so, declared hops need a named proxy, or
  // every forwarded client would be judged by the proxy's own address.
  test("are refused before the gateway starts, leaving no open session", async () => {
    const dir = workspace();
    await expect(studio.runStudioForeground({ workspace: dir, env: { AMC_ALLOWED_CIDRS: "10.0.0.0/8" }, trustedProxyHops: 1, apiPort: 0, ...others }))
      .rejects.toThrow(PROXY_TRUST_REFUSAL);
    expect(openSessions(dir)).toBe(0);
    const hostDir = mkdtempSync(join(tmpdir(), "amc-lan-allow-host-"));
    roots.push(hostDir);
    await expect(studio.runStudioForeground({ workspace: dir, hostDir, env: {}, trustedProxyHops: 1, apiPort: 0 })).rejects.toThrow(PROXY_TRUST_REFUSAL);
  }, 120_000);

  test("host mode hands the named proxies to the router, which judges the forwarded client", async () => {
    const hostDir = mkdtempSync(join(tmpdir(), "amc-lan-allow-host-"));
    roots.push(hostDir);
    const runtime = await studio.runStudioForeground({ workspace: workspace(), hostDir, trustedProxyHops: 1, apiPort: 0,
      env: { AMC_TRUSTED_PROXY_CIDRS: "127.0.0.1/32", AMC_ALLOWED_CIDRS: "10.9.0.0/16" } });
    try {
      expect(await status(runtime.state.apiPort, { "x-forwarded-for": "10.9.1.2" })).toBe(200);
      expect(await status(runtime.state.apiPort, { "x-forwarded-for": "192.0.2.9" })).toBe(403);
    } finally {
      await runtime.stop();
    }
  }, 120_000);
});

describe("public bind open to every address", () => {
  test("is refused before the gateway starts, whatever AMC_LAN_MODE says, and leaves no open session or socket", async () => {
    const dir = workspace();
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(() => { throw new Error("unexpected listener before public-bind refusal"); });
    const env = { AMC_BIND: "0.0.0.0", AMC_ALLOWED_CIDRS: "0.0.0.0/0", AMC_LAN_MODE: "true" };
    // allowPublicBind mirrors the CLI, which passes AMC_ALLOW_PUBLIC_BIND || AMC_LAN_MODE.
    await expect(studio.runStudioForeground({ workspace: dir, env, allowPublicBind: true, apiPort: 0, ...others }))
      .rejects.toThrow(PUBLIC_BIND_REFUSAL);
    expect(openSessions(dir)).toBe(0);
    expect(listen, "no service attempted to open a listening socket").not.toHaveBeenCalled();
    // The acknowledged start (AMC_ALLOW_PUBLIC_BIND=1) is asserted in tests/listenPolicy.test.ts: listening on 0.0.0.0
    // here would raise the application firewall prompt on a developer machine.
  }, 120_000);
});

describe("gateway allow list default", () => {
  test("an absent or empty list is loopback only, never every address", () => {
    expect(ipAllowedByCidrs("127.0.0.1", [])).toBe(true);
    expect(ipAllowedByCidrs("::1", [])).toBe(true);
    expect(ipAllowedByCidrs("127.0.0.2", [])).toBe(false);
    expect(ipAllowedByCidrs("192.0.2.9", [])).toBe(false);
    expect(ipAllowedByCidrs("192.0.2.9", ["192.0.2.0/24"])).toBe(true);
  });
});
