import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ensureLeaseRevocationStore } from "../src/leases/leaseCli.js";
import { inspectOtlpApplication } from "../src/watch/otlpSetupInspect.js";
import { firstTraceReceipt } from "../src/watch/otlpFirstReceipt.js";
import { runFirstTraceProbe, traceCollectorConfig, writeTraceLease } from "../src/watch/otlpSetup.js";
import { handleOtlpHttp } from "../src/watch/otlpReceiver.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";

const clean: string[] = [];
function directory() { const d = mkdtempSync(join(tmpdir(), "amc-first-trace-")); clean.push(d); return d; }
afterEach(() => { vi.unstubAllEnvs(); for (const d of clean.splice(0)) rmSync(d, { recursive: true, force: true }); });

it("refuses a different Collector version when preparing the qualification config", () => {
  const workspace = directory();
  expect(traceCollectorConfig(workspace, "otelcol version 0.143.0")).toBe(traceCollectorConfig(workspace));
  expect(() => traceCollectorConfig(workspace, "otelcol version 0.142.0")).toThrow("Collector differs from the fixture version");
});

it("reports manifest, import and provider registration evidence without exposing secrets or evaluating the app", () => {
  const d = directory();
  expect(inspectOtlpApplication(d, {}).profiles).toEqual([]);
  for (const [name, contents] of [
    ["pyproject.toml", 'dependencies = ["opentelemetry-sdk"]'], ["service.py", "from opentelemetry import trace\ntrace.set_tracer_provider(provider)"],
    ["package.json", '{"dependencies":{"@opentelemetry/sdk-node":"1"}}'], ["server.ts", 'import { NodeSDK } from "@opentelemetry/sdk-node";\nsdk.start()'],
    ["go.mod", "require go.opentelemetry.io/otel v1.30.0"], ["server.go", 'import "go.opentelemetry.io/otel"\notel.SetTracerProvider(p)'],
    ["pom.xml", "<groupId>io.opentelemetry</groupId>"], ["App.java", "import io.opentelemetry.api.OpenTelemetry;\nsdk.buildAndRegisterGlobal();"],
    [".env", "SECRET=SENSITIVE_VALUE"], ["Dockerfile", 'ENV X=SENSITIVE_VALUE'],
  ]) writeFileSync(join(d, name!), contents!);
  mkdirSync(join(d, "node_modules"));
  symlinkSync(join(d, ".env"), join(d, "trick.ts"));
  const result = inspectOtlpApplication(d, { OTEL_EXPORTER_OTLP_HEADERS: "bearer=SENSITIVE_VALUE", OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "SENSITIVE_VALUE",
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://SENSITIVE_VALUE@localhost:4318/v1/traces?key=SENSITIVE_VALUE" });
  expect(result.profiles).toHaveLength(4);
  expect(result.profiles.map(profile => profile.status)).toEqual(Array(4).fill("existing-registration-hint"));
  expect(JSON.stringify(result)).not.toContain("SENSITIVE_VALUE");
  expect(result).toMatchObject({ protocol: "unknown", endpointHost: "http://localhost:4318", headerConfigured: true,
    route: "use-loopback-collector", receipt: "unverified" });
  expect(inspectOtlpApplication(d, { OTEL_SDK_DISABLED: "true" }).route).toBe("disabled");
  expect(inspectOtlpApplication(d, { OTEL_EXPORTER_OTLP_PROTOCOL: "grpc", OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/json" }).route)
    .toBe("direct-json-if-supported-by-exporter");
});

it("verifies only a matching sealed scoped receipt, preserves a replay identity and protects the credential file", async () => {
  const workspace = directory();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "first-trace-test-passphrase");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  ensureLeaseRevocationStore(workspace);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as { port: number };
    vi.stubEnv("AMC_STUDIO_PORT", String(port));
    const scope = { workspace, project: "shop", agent: "trace-test" };
    const selector = { ...scope, trace: "1".repeat(32), span: "0000000000000001", since: Date.now(), synthetic: true };
    const outcomes = await Promise.all([runFirstTraceProbe(scope, selector), runFirstTraceProbe(scope, selector)]);
    expect(outcomes.map(r => r.status).sort()).toEqual(["already-received", "received"]);
    const receipt = firstTraceReceipt(selector)!;
    expect(receipt).toMatchObject({ trustTier: "SELF_REPORTED", traffic: "synthetic_example", anchored: false });
    expect(outcomes.map(r => r.receipt.receiptId)).toEqual([receipt.receiptId, receipt.receiptId]);
    expect(firstTraceReceipt({ ...selector, fingerprint: receipt.monitorFingerprint! })?.anchored).toBe(true);
    expect(() => firstTraceReceipt({ ...selector, fingerprint: "0".repeat(64) })).toThrow(/fingerprint/);
    for (const change of [{ agent: "someone-else" }, { project: "another" }, { synthetic: false }, { trace: "2".repeat(32) },
      { span: "0000000000000002" }, { since: Date.now() + 1000 }]) expect(firstTraceReceipt({ ...selector, ...change })).toBeNull();
    const path = join(workspace, "lease");
    writeTraceLease(scope, path, false);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const original = readFileSync(path);
    expect(() => writeTraceLease(scope, path, true)).toThrow();
    expect(readFileSync(path)).toEqual(original);
    expect(traceCollectorConfig(workspace)).toContain("endpoint: http://127.0.0.1:" + port);
    expect(traceCollectorConfig(workspace)).not.toContain(original.toString().trim());
    vi.stubEnv("AMC_OTLP_RECEIVER_REGION", "eu-west-1");
    const regionalScope = { ...scope, region: "eu-west-1" };
    const routed = await runFirstTraceProbe(regionalScope, selector);
    expect(routed).toMatchObject({status:"received",receipt:{routingRegion:"eu-west-1"}});
    expect(routed.receipt.receiptId).not.toBe(receipt.receiptId);
    expect(await runFirstTraceProbe(regionalScope, selector)).toMatchObject({status:"already-received",receipt:{receiptId:routed.receipt.receiptId}});
    await expect(runFirstTraceProbe({...scope,region:"us-east-1"}, selector)).rejects.toThrow(/HTTP 403/);
    const ledger = openLedger(workspace);
    try {
      expect(() => ledger.db.prepare("UPDATE evidence_events SET writer_sig = 'invalid' WHERE id = ?").run(receipt.receiptId)).toThrow(/immutable/i);
    } finally { ledger.close(); }
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}, 60_000);
