import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { tmpdir, availableParallelism, totalmem, release } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test, expect, vi } from "vitest";
import { gatewayConfigSchema, initGatewayConfig } from "../../src/gateway/config.js";
import { startGateway } from "../../src/gateway/server.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { openLedger, verifyLedgerIntegrity } from "../../src/ledger/ledger.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

// At 25ms per request, one health check in 24 stays below Studio's 120 checks per minute.
const httpMix = ["studioHealth", ...Array<string>(12).fill("gatewayHealth"), ...Array<string>(11).fill("consoleHome")];

async function measure(seconds: number, pause: number, request: (n: number) => Promise<void>) {
  const start = performance.now(), samples: number[] = [];
  let errors = 0;
  do {
    const t = performance.now();
    try { await request(samples.length); } catch { errors++; }
    samples.push(performance.now() - t);
    await delay(pause);
  } while (performance.now() - start < seconds * 1000);
  const elapsed = (performance.now() - start) / 1000;
  samples.sort((a, b) => a - b);
  return { seconds: elapsed, samples: samples.length, errors, errorRate: errors / samples.length,
    successesPerSecond: (samples.length - errors) / elapsed, p95Ms: samples[Math.ceil(samples.length * 0.95) - 1] };
}

const baseline = JSON.parse(readFileSync(new URL("./sustainedBaseline.json", import.meta.url), "utf8"));
type Measurement = Awaited<ReturnType<typeof measure>>;
function delta(current: Measurement, reference: Measurement) {
  return { p95Ms: current.p95Ms - reference.p95Ms, errorRate: current.errorRate - reference.errorRate,
    successesPerSecond: current.successesPerSecond - reference.successesPerSecond };
}

test("the load sampler counts failed attempts and reports latency", async () => {
  expect(baseline).toMatchObject({ httpMix, httpPauseMs: 25, writePauseMs: 50, short: false, ledgerVerified: true });
  expect(baseline.http.seconds).toBeGreaterThanOrEqual(600);
  expect(baseline.writes.seconds).toBeGreaterThanOrEqual(1800);
  expect(delta({ ...baseline.http, p95Ms: baseline.http.p95Ms + 5 }, baseline.http))
    .toEqual({ p95Ms: 5, errorRate: 0, successesPerSecond: 0 });
  expect(httpMix.filter(path => path === "studioHealth").length * 60_000 / 25 / httpMix.length).toBeLessThan(120);
  expect(await measure(0, 0, async () => { throw Error("fixture"); })).toMatchObject({ samples: 1, errors: 1, errorRate: 1 });
});

if (process.env.AMC_SUSTAINED_LOAD === "1") test("release load sample on loopback and a single SQLite writer", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-load-"));
  const workspace = join(root, "ledger"), service = join(root, "service");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  let studio: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  const short = process.env.AMC_LOAD_SMOKE === "1";
  try {
    initWorkspace({ workspacePath: service, trustBoundaryMode: "isolated" });
    initGatewayConfig(service, gatewayConfigSchema.parse({
      listen: { host: "127.0.0.1", port: 0 },
      redaction: { headerKeysDenylist: ["authorization"], jsonPathsDenylist: [], textRegexDenylist: [] },
      upstreams: { test: { baseUrl: "http://127.0.0.1:9", auth: { type: "none" }, allowLocalhost: true } },
      routes: [{ prefix: "/test", upstream: "test", stripPrefix: true, openaiCompatible: false }]
    }));
    gateway = await startGateway({ workspace: service });
    studio = await startStudioApiServer({ workspace: service, host: "127.0.0.1", port: 0, token: randomUUID() });
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    const urls: Record<string, string> = { studioHealth: studio.url + "/healthz",
      gatewayHealth: "http://127.0.0.1:" + gateway.port + "/__amc/health", consoleHome: studio.url + "/console/home" };
    const statuses: Record<string, number> = {};
    const ledger = openLedger(workspace);
    const sessionId = randomUUID();
    const started = new Date().toISOString();
    try {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "load", binarySha256: "fixture" });
      const [http, writes] = await Promise.all([
        measure(short ? 2 : 600, 25, async n => {
          const route = httpMix[n % httpMix.length]!;
          let status = "transport-error";
          try {
            const response = await fetch(urls[route]!, { signal: AbortSignal.timeout(5000), redirect: "error" });
            await response.arrayBuffer();
            status = String(response.status);
            if (!response.ok) throw Error("HTTP status " + response.status);
          } finally {
            const key = route + ":" + status;
            statuses[key] = (statuses[key] ?? 0) + 1;
          }
        }).then(row => { console.log("HTTP sample", row); return row; }),
        measure(short ? 3 : 1800, 50, async n => {
          ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: "record-" + n, inline: true });
        })
      ]);
      ledger.sealSession(sessionId);
      const verified = verifyLedgerIntegrity(workspace);
      const summary = { schema: "amc.sustained-load/1", started, short, node: process.version, platform: process.platform,
        revision: process.env.GITHUB_SHA || process.env.AMC_LOAD_REVISION || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        host: { arch: process.arch, osRelease: release(), cpus: availableParallelism(), memoryBytes: totalmem() },
        scope: "Paced loopback HTTP and SQLite sample. No capacity or saturation estimate.",
        singleWriter: true, httpPauseMs: 25, writePauseMs: 50,
        httpMix, statuses, http, writes, ledgerVerified: verified.ok,
        comparison: short ? null : { reference: baseline.revision, platform: baseline.platform, node: baseline.node,
          advisoryOnly: true, httpDelta: delta(http, baseline.http), writeDelta: delta(writes, baseline.writes) } };
      console.log(JSON.stringify(summary));
      if (process.env.AMC_LOAD_REPORT) writeFileSync(process.env.AMC_LOAD_REPORT, JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });
      expect(verified.ok, verified.errors.slice(0, 3).join(" ")).toBe(true);
      expect(http.errors + writes.errors).toBe(0);
      expect(http.seconds).toBeLessThan(short ? 15 : 660);
      expect(writes.seconds).toBeLessThan(short ? 15 : 1980);
    } finally { ledger.close(); }
  } finally {
    await studio?.close();
    await gateway?.close();
    lockVault(workspace);
    lockVault(service);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 2_400_000);
