// Local, synthetic transport acceptance. Build AMC and install the pinned example SDKs before running.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getPublicKeyPem } from "../dist/crypto/keys.js";
import { boundProviderKey } from "../dist/keys/keyset.js";
import { ensureLeaseRevocationStore } from "../dist/leases/leaseCli.js";
import { startStudioApiServer } from "../dist/studio/studioServer.js";
import { firstTraceReceipt } from "../dist/watch/otlpFirstReceipt.js";
import { COLLECTOR_VERSION, traceCollectorConfig, writeTraceLease } from "../dist/watch/otlpSetup.js";
import { listProjectedSpans } from "../dist/watch/traceProjection.js";
import { initWorkspace } from "../dist/workspace.js";

const exec = promisify(execFile);
const fixture = fileURLToPath(new URL("../examples/otel-first-trace/", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));
const scope = { agent: "sdk-qualification", project: "matched-transports" };
const schedule = Array.from({ length: 4 }, (_, block) =>
  (block % 2 ? ["http-protobuf", "grpc"] : ["grpc", "http-protobuf"]).flatMap((transport) =>
    (block % 2 ? ["go", "typescript", "typescript"] : ["typescript", "typescript", "go"]).map(
      (language, index, order) => ({
        block: block + 1,
        transport,
        language,
        control: language === "typescript" && order.indexOf(language) !== index,
      })
    )
  )
).flat();
function table(rows) {
  return ["typescript", "go"].flatMap((language) =>
    ["grpc", "http-protobuf"].flatMap((transport) =>
      (language === "typescript" ? [false, true] : [false]).map((control) => {
        const group = rows.filter(
          (r) => r.language === language && r.transport === transport && r.control === control
        );
        const measured = group.filter((r) => r.state === "verified");
        const times = measured.map((r) => r.elapsedMs).sort((a, b) => a - b);
        const q = (p) => (times.length ? times[Math.ceil(p * times.length) - 1] : null);
        return {
          language,
          transport,
          control,
          expected: group.length,
          verified: measured.length,
          unavailable: group.length - measured.length,
          distinctReceipts: new Set(measured.map((r) => r.receiptId)).size,
          p50Ms: q(0.5),
          p95Ms: q(0.95),
        };
      })
    )
  );
}
const selectFingerprint = (workspace) =>
  sha(boundProviderKey(workspace, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor"));
function verifyRow(workspace, row, fingerprint) {
  assert(/^[a-f0-9]{32}$/.test(row.traceId) && /^[a-f0-9]{16}$/.test(row.spanId));
  assert(Number.isSafeInteger(row.since) && row.since > 0);
  const receipt = firstTraceReceipt({
    ...scope,
    workspace,
    trace: row.traceId,
    span: row.spanId,
    since: row.since,
    synthetic: true,
    fingerprint,
  });
  if (!receipt?.anchored) throw Error("Missing anchored source");
  const projected = listProjectedSpans(workspace, {
    agentId: scope.agent,
    projectId: scope.project,
    traceId: row.traceId,
  }).spans;
  assert.equal(projected.length, 1);
  const [span] = projected;
  assert.equal(span.eventId, receipt.receiptId);
  assert.equal(span.spanId, row.spanId);
  assert.equal(span.kind, "TOOL");
  assert.equal(span.status, "error");
  assert.equal(span.inputTokens, 0);
  assert.equal(span.outputTokens, null);
  assert.equal(span.trafficClass, "synthetic_example");
  return {
    receiptId: span.eventId,
    eventHash: span.eventHash,
    payloadSha256: span.payloadSha256,
    fieldPolicy: span.policySha256,
  };
}
async function portNumber() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((ok) => socket.close(ok));
  return port;
}
async function ready(port, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error("Collector stopped before readiness");
    const ok = await new Promise((done) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("error", () => done(false));
      socket.once("connect", () => {
        socket.destroy();
        done(true);
      });
    });
    if (ok) return;
    await delay(50);
  }
  throw Error("Collector readiness timeout");
}
const [mode, directory, rootPin, reportPin] = process.argv.slice(2);
if (
  !["run", "verify"].includes(mode) ||
  !directory ||
  (mode === "verify" && ![rootPin,reportPin].every(pin => /^[a-f0-9]{64}$/.test(pin ?? "")))
)
  throw Error("Use run NEW_DIRECTORY or verify DIRECTORY EXPECTED_SIGNER_SHA256 EXPECTED_REPORT_SHA256.");
const root = resolve(directory),
  workspace = join(root, "workspace"),
  reportFile = join(root, "sdk-pairs.json");
if (mode === "run") mkdirSync(root, { mode: 0o700 });
process.env.AMC_HOME = join(root, "state");
process.env.AMC_CONTROL_CHECKPOINT_DIR = join(root, "checkpoints");
if (mode === "verify") {
  const bytes = readFileSync(reportFile);
  assert.equal(sha(bytes),reportPin,"Measurement report differs from the independently recorded digest");
  const report = JSON.parse(bytes.toString("utf8"));
  assert.equal(report.schema, "amc.synthetic-sdk-pairs/v1");
  assert.equal(report.fingerprint, rootPin);
  assert.deepEqual(
    report.rows.map(({ block, transport, language, control }) => ({ block, transport, language, control })),
    schedule
  );
  const seen = new Set();
  for (const row of report.rows) {
    if (row.state === "unavailable") continue;
    assert.equal(row.state, "verified");
    assert(Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0);
    assert.equal(row.exportAttempts, 2);
    for (const [key, value] of Object.entries(verifyRow(workspace, row, rootPin))) assert.equal(row[key], value);
    assert(!seen.has(row.receiptId));
    seen.add(row.receiptId);
  }
  assert.deepEqual(report.table, table(report.rows));
  console.log(JSON.stringify({ verifiedReceipts: seen.size, table: report.table }));
} else {
  process.env.AMC_VAULT_PASSPHRASE = randomBytes(32).toString("hex");
  const collector = realpathSync(process.env.AMC_QUAL_COLLECTOR ?? "otelcol");
  const deps = realpathSync(process.env.AMC_QUAL_TS_MODULES ?? join(fixture, "typescript", "node_modules"));
  const go = process.env.AMC_QUAL_GO ?? "go";
  const version = (await exec(collector, ["--version"])).stdout.trim();
  assert(version.includes(COLLECTOR_VERSION), "Collector differs from the fixture version");
  const goBin = join(root, "send-go"),
    tsFile = join(root, "send-trace.mts");
  await exec(go, ["build", "-mod=readonly", "-o", goBin, "."], { cwd: join(fixture, "go"), timeout: 120000 });
  const goInfo = (await exec(go, ["version", "-m", goBin])).stdout;
  assert(goInfo.includes("go.opentelemetry.io/otel/sdk\tv1.38.0"));
  const pinned = JSON.parse(readFileSync(join(fixture, "typescript", "package.json"), "utf8")).dependencies;
  for (const [pkg, v] of Object.entries(pinned))
    assert.equal(JSON.parse(readFileSync(join(deps, pkg, "package.json"), "utf8")).version, v);
  copyFileSync(join(fixture, "typescript", "send-trace.mts"), tsFile);
  symlinkSync(deps, join(root, "node_modules"), "dir");
  mkdirSync(workspace, { mode: 0o700 });
  initWorkspace({ workspacePath: workspace, agentId: scope.agent, trustBoundaryMode: "isolated" });
  ensureLeaseRevocationStore(workspace);
  const fingerprint = selectFingerprint(workspace);
  const report = {
    schema: "amc.synthetic-sdk-pairs/v1",
    fingerprint,
    provider: "none",
    expectedDistinctSpansPerTrial: 1,
    workload: { kind: "TOOL", status: "error", inputTokens: 0, exports: 2 },
    versions: {
      node: process.version,
      collector: version,
      typescript: pinned,
      go: goInfo.replace(goBin, "fixture"),
    },
    hashes: {
      collector: sha(readFileSync(collector)),
      go: sha(readFileSync(goBin)),
      typescript: sha(readFileSync(tsFile)),
    },
    rows: [],
    table: [],
  };
  const lease = join(root, "collector-lease");
  let studio, child;
  try {
    writeTraceLease({ ...scope, workspace }, lease, true);
    studio = await startStudioApiServer({
      workspace,
      host: "127.0.0.1",
      port: 0,
      token: randomBytes(32).toString("hex"),
    });
    process.env.AMC_STUDIO_PORT = String(studio.port);
    const grpc = await portNumber();
    let http = await portNumber();
    while (http === grpc) http = await portNumber();
    const config = join(root, "collector.yaml");
    writeFileSync(
      config,
      traceCollectorConfig(workspace)
        .replace("127.0.0.1:4317", "127.0.0.1:" + grpc)
        .replace("127.0.0.1:4318", "127.0.0.1:" + http),
      { mode: 0o600 }
    );
    child = spawn(collector, ["--config", config], {
      env: { PATH: process.env.PATH, AMC_OTLP_LEASE: readFileSync(lease, "utf8").trim() },
      stdio: "ignore",
    });
    await Promise.all([ready(grpc, child), ready(http, child)]);
    const seen = new Set();
    for (const trial of schedule) {
      const port = String(trial.transport === "grpc" ? grpc : http);
      const start = performance.now();
      try {
        const { stdout } = await exec(
          trial.language === "go" ? goBin : process.execPath,
          trial.language === "go"
            ? ["-transport", trial.transport, "-port", port]
            : ["--experimental-strip-types", tsFile, trial.transport, port],
          { cwd: root, env: { PATH: process.env.PATH, NO_PROXY: "127.0.0.1,localhost" }, timeout: 20000 }
        );
        const { transport, since, traceId, spanId, attempts } = JSON.parse(stdout);
        assert.equal(transport, trial.transport);
        assert.equal(attempts, 2);
        const sample = { ...trial, since, traceId, spanId };
        let proof;
        for (let wait = 0; wait < 30; wait++) {
          try {
            proof = verifyRow(workspace, sample, fingerprint);
            break;
          } catch {
            await delay(100);
          }
        }
        assert(proof && !seen.has(proof.receiptId));
        seen.add(proof.receiptId);
        report.rows.push({
          ...sample,
          ...proof,
          state: "verified",
          exportAttempts: attempts,
          elapsedMs: Math.round((performance.now() - start) * 100) / 100,
        });
      } catch {
        report.rows.push({ ...trial, state: "unavailable", reason: "export_or_verified_read_failed" });
      }
      report.table = table(report.rows);
      writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    }
    console.log(JSON.stringify({ fingerprint, reportSha256:sha(readFileSync(reportFile)), table: report.table }));
    if (seen.size !== schedule.length) process.exitCode = 1;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const ended = once(child, "exit");
      child.kill("SIGTERM");
      await Promise.race([ended, delay(2000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await ended;
      }
    }
    if (studio) await studio.close();
    rmSync(lease, { force: true });
  }
}
