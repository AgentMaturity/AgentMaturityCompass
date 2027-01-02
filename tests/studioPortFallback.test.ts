import { mkdirSync, mkdtempSync, rmSync, existsSync, writeFileSync, renameSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { assertDesktopSettings, prepareNewDesktopSettings, DESKTOP_SESSION_PROTOCOL } from "../src/studio/studioSettings.js";
import * as publication from "../src/transparency/workspacePublication.js";
import { appendTransparencyEntry } from "../src/transparency/logChain.js";
import * as approval from "../src/approvals/approvalPolicyEngine.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { initPluginWorkspace } from "../src/plugins/pluginApi.js";
import { agentDashboardDir } from "../src/dashboard/build.js";
import * as gateway from "../src/gateway/server.js";
import * as trust from "../src/trust/trustConfig.js";
import { readStudioState, writeStudioState } from "../src/studio/studioState.js";
import { runningStudioBridgeBase } from "../src/studio/studioBridge.js";
import { initHostDb } from "../src/workspaces/hostDb.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { assertDesktopReentry, runStudioForeground, startStudioDaemon } from "../src/studio/studioSupervisor.js";
import { initWorkspace } from "../src/workspace.js";

// LIVE-RUNTIME-10 (D-R7): a configured port that is busy is a hard error naming it and its source; a busy default port
// falls back; host mode never falls back; the router reports the port it is bound to.
const roots: string[] = [];
const holders: Server[] = [];
afterEach(async () => {
  while (holders.length > 0) await new Promise<void>((done) => holders.pop()!.close(() => done()));
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function dir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  roots.push(path);
  return path;
}

function workspace(): string {
  const path = dir("amc-port-policy-");
  initWorkspace({ workspacePath: path, trustBoundaryMode: "isolated" });
  return path;
}

/** Holds a loopback port; with `port` it holds that one, or resolves null when another process already has it. */
async function hold(port = 0): Promise<number | null> {
  const server = createServer();
  const bound = await new Promise<boolean>((resolvePromise) => {
    server.once("error", () => resolvePromise(false));
    server.listen(port, "127.0.0.1", () => resolvePromise(true));
  });
  if (!bound) return null;
  holders.push(server);
  const address = server.address();
  return typeof address === "object" && address ? address.port : null;
}

function openSessions(path: string): number {
  const db = new Database(join(path, ".amc", "evidence.sqlite"), { readonly: true });
  try {
    return (db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE ended_ts IS NULL").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolvePromise(true); });
    socket.once("error", () => resolvePromise(false));
  });
}

const others = { gatewayPort: 0, proxyPort: 0, dashboardPort: 0 };

describe("desktop admission before any service starts", () => {
  const outcomes = ["settled", "changed again", "altered policy"] as const;
  test.each(outcomes)("an existing desktop across one concurrent audit append checks a fresh snapshot (%s)", async outcome => {
    const root = workspace();
    await prepareNewDesktopSettings(root);
    initUsersConfig({ workspace: root, username: "desktop-user", password: "desktop-fixture-2026" });
    const current = publication.assertTransparencyStateCurrent;
    const path = approval.approvalPolicyPath(root);
    const before = readFileSync(path, "utf8");
    const signature = readFileSync(path + ".sig");
    const verify = vi.spyOn(approval, "verifyApprovalPolicySignature");
    const check = vi.spyOn(publication, "assertTransparencyStateCurrent");
    let appended = 0;
    // Invoke the real checks. A different signed event lands just after the snapshot was taken.
    const publish = (state: publication.TransparencyState) => {
      appendTransparencyEntry({ workspace: root, type: "AUDIT_POLICY_APPLIED", agentId: "default",
        artifact: { kind: "policy", id: "other-" + appended, sha256: "0".repeat(64) } });
      appended++;
      if (outcome === "altered policy") writeFileSync(path, "# changed\n" + before);
      if (outcome === "changed again" && appended === 1) check.mockImplementationOnce(publish);
      current(state);
    };
    check.mockImplementationOnce(publish);
    try {
      if (outcome === "settled") {
        await expect(assertDesktopSettings(root, "existing")).resolves.toBeUndefined();
      } else {
        await expect(runStudioForeground({ workspace: root, env: { AMC_STUDIO_DESKTOP: "1" },
          apiHost: "127.0.0.1", apiPort: 0, metricsPort: 0, ...others })).rejects.toThrow(/desktop.*settings/i);
        expect(openSessions(root)).toBe(0);
      }
      expect(verify.mock.results[0]?.value).toMatchObject({ valid: false, receiptChanged: true });
      expect(verify).toHaveBeenCalledTimes(2);
      expect(appended).toBe(outcome === "changed again" ? 2 : 1);
      expect(readFileSync(path, "utf8")).toBe(outcome === "altered policy" ? "# changed\n" + before : before);
      expect(readFileSync(path + ".sig")).toEqual(signature);
    } finally { check.mockRestore(); verify.mockRestore(); }
  });

  test.each(["setup", "existing"] as const)("no second check on setup or a lookalike error (%s)", async mode => {
    const root = workspace();
    await prepareNewDesktopSettings(root);
    if (mode === "existing") initUsersConfig({ workspace: root, username: "desktop-user", password: "desktop-fixture-2026" });
    const fault = mode === "setup" ? new publication.TransparencyStateChangedError()
      : new Error("transparency state changed while signing was prepared; retry the operation");
    const verify = vi.spyOn(approval, "verifyApprovalPolicySignature");
    const check = vi.spyOn(publication, "assertTransparencyStateCurrent").mockImplementationOnce(() => { throw fault; });
    try {
      await expect(assertDesktopSettings(root, mode)).rejects.toThrow(/desktop.*settings/i);
      expect(verify).toHaveBeenCalledTimes(1);
      expect(verify.mock.results[0]?.value.receiptChanged).toBe(mode === "setup" ? true : undefined);
    } finally { check.mockRestore(); verify.mockRestore(); }
  });

  test("only a fresh desktop can publish defaults and claim an owner, then reopen with signed settings", async () => {
    const root = workspace();
    expect(DESKTOP_SESSION_PROTOCOL).toBe((JSON.parse(readFileSync("package.json", "utf8")) as { amcDesktopProtocol: string }).amcDesktopProtocol);
    await prepareNewDesktopSettings(root);
    await expect(prepareNewDesktopSettings(root)).rejects.toThrow(/desktop.*settings/i);
    const settings = { workspace: root, env: { AMC_STUDIO_DESKTOP: "1" }, apiHost: "127.0.0.1", apiPort: 0, metricsPort: 0, ...others };
    const offer = vi.fn();
    const owner = await runStudioForeground({ ...settings, consumeFirstOwnerPermit: () => true, firstOwnerTerminal: offer });
    try {
      expect(owner.state.untrustedConfig).toBe(false);
      expect(offer).toHaveBeenCalledTimes(1);
    } finally { await owner.stop(); }
    await expect(runStudioForeground(settings)).rejects.toThrow(/desktop.*settings/i);
    initUsersConfig({ workspace: root, username: "desktop-user", password: "desktop-fixture-2026" });
    await expect(runStudioForeground({ ...settings, consumeFirstOwnerPermit: () => true, firstOwnerTerminal: offer }))
      .rejects.toThrow(/desktop.*settings/i);
    const reopened = await runStudioForeground(settings);
    try {
      expect(reopened.state.untrustedConfig).toBe(false);
      expect(reopened.state.desktopProtocol).toBe(DESKTOP_SESSION_PROTOCOL);
      await expect(assertDesktopReentry(root, reopened.state)).resolves.toBeUndefined();
      for (const change of [{ desktopProtocol: "older" }, { untrustedConfig: true }, { catalogRecovery: true as const }, { host: "0.0.0.0" }]) {
        await expect(assertDesktopReentry(root, { ...reopened.state, ...change })).rejects.toThrow(/desktop.*settings/i);
      }
    } finally { await reopened.stop(); }
    await expect(runStudioForeground({ ...settings, metricsHost: "0.0.0.0" })).rejects.toThrow(/desktop.*settings/i);
    expect(offer).toHaveBeenCalledTimes(1);
  }, 120_000);

  test.each(["missing approval", "damaged approval", "incomplete plugins", "notary unavailable"])("refuses %s without initializing or opening listeners", async fault => {
    const root = workspace();
    initPluginWorkspace({ workspace: root });
    const file = join(root, ".amc", "approval-policy.yaml");
    if (fault !== "missing approval") approval.initApprovalPolicy(root);
    if (fault === "damaged approval") writeFileSync(file, "damaged signed file");
    if (fault === "incomplete plugins") renameSync(join(root, ".amc", "plugins", "installed.lock.json"), join(root, "saved-lock"));
    const notary = fault === "notary unavailable" ? vi.spyOn(trust, "checkNotaryTrust").mockRejectedValue(new Error("fixture unavailable")) : null;
    const gatewayLaunch = vi.spyOn(gateway, "startGateway").mockRejectedValue(new Error("gateway called"));
    const offer = vi.fn();
    try {
      await expect(runStudioForeground({ workspace: root, env: { AMC_STUDIO_DESKTOP: "1" }, firstOwnerTerminal: offer,
        consumeFirstOwnerPermit: () => true, apiPort: 0, metricsPort: 0, ...others }))
        .rejects.toThrow(/desktop.*settings/i);
      expect(gatewayLaunch).not.toHaveBeenCalled();
      expect(offer).not.toHaveBeenCalled();
      if (fault === "missing approval") expect(existsSync(file)).toBe(false);
      if (fault === "incomplete plugins") expect(existsSync(join(root, ".amc", "plugins", "installed.lock.json"))).toBe(false);
      if (fault === "notary unavailable") expect(notary).toHaveBeenCalled();
    } finally {
      notary?.mockRestore();
      gatewayLaunch.mockRestore();
    }
  }, 60_000);
});

describe("single-workspace port policy", () => {
  test("a dashboard write failure closes metrics and the gateway before retry", async () => {
    const path = workspace();
    const blocked = join(agentDashboardDir(path), "index.html");
    mkdirSync(blocked, { recursive: true });
    const gatewayPort = (await hold())!, metricsPort = (await hold())!;
    for (const holder of holders.splice(0)) await new Promise<void>(done => holder.close(() => done()));
    const settings = { workspace: path, apiPort: 0, ...others, gatewayPort, metricsPort };
    await expect(runStudioForeground(settings)).rejects.toThrow(/index\.html/);
    expect(await listening(gatewayPort)).toBe(false);
    expect(await listening(metricsPort)).toBe(false);
    expect(openSessions(path)).toBe(0);
    renameSync(blocked, join(path, "obstacle"));
    const next = await runStudioForeground(settings);
    await next.stop();
  }, 120_000);

  test("one Studio owns the folder until it stops, even on separate ports", async () => {
    const path = workspace();
    const settings = { workspace: path, apiPort: 0, metricsPort: 0, ...others };
    const starts = await Promise.allSettled([runStudioForeground(settings), runStudioForeground(settings)]);
    const active = starts.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    try {
      expect(active).toHaveLength(1);
      expect(starts.find(result => result.status === "rejected")?.reason).toMatchObject({ message: expect.stringMatching(/studio.*folder/i) });
      expect(readStudioState(path)?.apiPort).toBe(active[0]!.state.apiPort);
      expect(await listening(active[0]!.state.apiPort)).toBe(true);
    } finally {
      await Promise.all(active.map(runtime => runtime.stop()));
    }
    expect(readStudioState(path)).toBeNull();
    const next = await runStudioForeground(settings);
    try {
      await active[0]!.stop();
      expect(readStudioState(path)?.apiPort).toBe(next.state.apiPort);
    } finally {
      await next.stop();
    }
  }, 120_000);

  test("Studio starts again after another process that held the folder was killed", async () => {
    const path = workspace(), settings = { workspace: path, apiPort: 0, metricsPort: 0, ...others };
    await (await runStudioForeground(settings)).stop();
    const holder = spawn(process.execPath, ["-e", `const Database = require("better-sqlite3");
      globalThis.held = new Database(process.argv[1]); held.exec("BEGIN EXCLUSIVE"); console.log("held"); setInterval(() => {}, 1000);`,
    join(path, ".amc", "studio", ".runtime.lock")], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await once(holder.stdout, "data");
      await expect(runStudioForeground(settings)).rejects.toThrow("Studio is already using this folder.");
    } finally {
      holder.kill("SIGKILL");
      await once(holder, "exit");
    }
    await (await runStudioForeground(settings)).stop();
  }, 120_000);

  test("a busy AMC_STUDIO_PORT is refused by name before anything starts", async () => {
    const path = workspace();
    const busy = (await hold())!;
    await expect(runStudioForeground({ workspace: path, env: { AMC_STUDIO_PORT: String(busy) }, metricsPort: 0, ...others }))
      .rejects.toThrow(`Port ${busy} (from AMC_STUDIO_PORT) is already in use. Stop the other process or change the port.`);
    expect(openSessions(path)).toBe(0);
  }, 120_000);

  test("a busy AMC_METRICS_PORT is refused by name the same way", async () => {
    const path = workspace();
    const busy = (await hold())!;
    await expect(runStudioForeground({ workspace: path, env: { AMC_METRICS_PORT: String(busy) }, apiPort: 0, ...others }))
      .rejects.toThrow(`Port ${busy} (from AMC_METRICS_PORT) is already in use.`);
    expect(openSessions(path)).toBe(0);
  }, 120_000);

  // Skeptic D4: startGateway opens its ledger session before it listens, so a busy gateway or proxy port used to fail
  // after the session opened and leave it open and unsealed.
  test("a busy gateway or proxy port is refused before the gateway opens its session", async () => {
    const path = workspace();
    const busy = (await hold())!;
    await expect(runStudioForeground({ workspace: path, env: { AMC_GATEWAY_PORT: String(busy) }, apiPort: 0, metricsPort: 0, dashboardPort: 0, proxyPort: 0, gatewayHost: "127.0.0.1", gatewayPort: busy }))
      .rejects.toThrow(`Port ${busy} (from AMC_GATEWAY_PORT) is already in use.`);
    // AMC_GATEWAY_PORT unset: the port is the default, and the message does not blame a variable nobody set.
    await expect(runStudioForeground({ workspace: path, env: {}, apiPort: 0, metricsPort: 0, dashboardPort: 0, proxyPort: 0, gatewayHost: "127.0.0.1", gatewayPort: busy }))
      .rejects.toThrow(`Port ${busy} (from the default gateway port; set AMC_GATEWAY_PORT to change it) is already in use.`);
    await expect(runStudioForeground({ workspace: path, env: { AMC_PROXY_PORT: String(busy) }, apiPort: 0, metricsPort: 0, dashboardPort: 0, gatewayPort: 0, gatewayHost: "127.0.0.1", proxyPort: busy }))
      .rejects.toThrow(`Port ${busy} (from AMC_PROXY_PORT) is already in use.`);
    expect(openSessions(path)).toBe(0);
  }, 120_000);

  test("a busy default port falls back to a free one", async () => {
    const path = workspace();
    await hold(3212); // null when another Studio on this shared machine already holds it: busy either way
    const runtime = await runStudioForeground({ workspace: path, env: {}, metricsPort: 0, ...others });
    try {
      expect(runtime.state.apiPort).not.toBe(3212);
      expect(runtime.state.apiPort).toBeGreaterThan(0);
    } finally {
      await runtime.stop();
    }
  }, 120_000);

  test("a failure after the gateway started closes what started, so no session stays open", async () => {
    const path = workspace();
    const gatewayPort = (await hold())!;
    await new Promise<void>((done) => holders.pop()!.close(() => done()));
    // 192.0.2.1 (TEST-NET-1) is on no interface: the API's listen fails after the gateway, metrics and dashboard started.
    await expect(runStudioForeground({ workspace: path, env: {}, apiHost: "192.0.2.1", gatewayHost: "127.0.0.1", metricsPort: 0, ...others, gatewayPort }))
      .rejects.toThrow(/EADDRNOTAVAIL|address not available/i);
    expect(openSessions(path)).toBe(0);
    expect(await listening(gatewayPort)).toBe(false);
  }, 120_000);
});

describe("host mode", () => {
  test.each(["state.json", "last-api-port"])("a host write failure at %s frees the router port and folder before retry", async name => {
    const root = dir("amc-port-host-ws-"), hostDir = dir("amc-port-host-");
    const blocked = join(root, ".amc", "studio", name);
    mkdirSync(blocked, { recursive: true });
    const apiPort = (await hold())!;
    await new Promise<void>(done => holders.pop()!.close(() => done()));
    const settings = { workspace: root, hostDir, apiHost: "127.0.0.1", apiPort };
    await expect(runStudioForeground(settings)).rejects.toThrow(name);
    expect(await listening(apiPort)).toBe(false);
    renameSync(blocked, join(root, "obstacle"));
    expect(readStudioState(root)).toBeNull();
    expect(runningStudioBridgeBase(root)).toBeNull();
    const next = await runStudioForeground(settings);
    try {
      expect(next.state.apiPort).toBe(apiPort);
    } finally { await next.stop(); }
  }, 120_000);

  test("the router reports its bound port for port 0", async () => {
    const hostDir = dir("amc-port-policy-host-");
    initHostDb(hostDir);
    const router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
    try {
      expect(router.port).toBeGreaterThan(0);
      expect(await listening(router.port)).toBe(true);
    } finally {
      await router.close();
    }
  }, 60_000);

  // C-03: `amc up --demo` ignored AMC_STUDIO_PORT and failed whenever another Studio held 3212.
  test("the local demo reads AMC_STUDIO_PORT", async () => {
    const free = (await hold())!;
    await new Promise<void>((done) => holders.pop()!.close(() => done()));
    const demo = { allowLocalDemoWorkspace: true, defaultWorkspaceId: "demo" };
    const root = dir("amc-port-demo-ws-"), hostDir = dir("amc-port-demo-");
    const chosen = await runStudioForeground({ workspace: root, hostDir, env: { AMC_STUDIO_PORT: String(free) }, ...demo });
    try {
      expect(chosen.state.apiPort).toBe(free);
      vi.stubEnv("AMC_STUDIO_DESKTOP", "1");
      const reopened = await startStudioDaemon(root, { hostDir, ...demo });
      expect(reopened.pid).toBe(chosen.state.pid);
      expect(reopened.apiPort).toBe(free);
      await expect(assertDesktopReentry(root, reopened)).rejects.toThrow(/desktop.*settings/i);
      const expectDemoRefusal = (requested = hostDir, id = demo.defaultWorkspaceId) =>
        expect(startStudioDaemon(root, { hostDir: requested, ...demo, defaultWorkspaceId: id })).rejects.toThrow(/local demo/i);
      await expectDemoRefusal(dir("amc-other-host-"));
      await expectDemoRefusal(hostDir, "different");
      writeStudioState(root, { ...reopened, host: "example.invalid" });
      await expectDemoRefusal();
      writeStudioState(root, { ...reopened, apiPort: (await hold())! });
      await expectDemoRefusal();
      writeStudioState(root, reopened);
    } finally {
      vi.unstubAllEnvs();
      await chosen.stop();
    }
  }, 120_000);

  test("a busy configured host port is refused, never replaced", async () => {
    const hostDir = dir("amc-port-policy-host-");
    const busy = (await hold())!;
    await expect(runStudioForeground({ workspace: dir("amc-port-policy-host-ws-"), hostDir, env: { AMC_HOST_PORT: String(busy) } }))
      .rejects.toThrow(/EADDRINUSE/);
  }, 120_000);
});
