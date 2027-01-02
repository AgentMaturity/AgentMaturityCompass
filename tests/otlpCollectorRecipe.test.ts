/**
 * The Collector recipe (docs/OBSERVABILITY_ONBOARDING.md): what the Collector's `otlphttp` exporter sends with
 * `encoding: json` (a gzip JSON body and the `x-amc-lease` header read from the `otel-setup lease-file` credential) is
 * accepted by the receiver and leaves a signed, sealed project receipt.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ensureLeaseRevocationStore } from "../src/leases/leaseCli.js";
import { firstTraceReceipt } from "../src/watch/otlpFirstReceipt.js";
import { handleOtlpHttp, isOtlpPath } from "../src/watch/otlpReceiver.js";
import { traceCollectorConfig, writeTraceLease } from "../src/watch/otlpSetup.js";
import { initWorkspace } from "../src/workspace.js";

let workspace = "";
let server: Server;
let base = "";

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "amc-otlp-recipe-"));
  process.env.AMC_VAULT_PASSPHRASE = "otlp-recipe-test-passphrase";
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  ensureLeaseRevocationStore(workspace);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (isOtlpPath(url.pathname)) void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
  rmSync(workspace, { recursive: true, force: true });
});

test("the Collector's otlphttp JSON export, gzip with the lease-file credential, is accepted and leaves a signed receipt", async () => {
  const config = traceCollectorConfig(workspace);
  expect(config).toContain("    encoding: json");
  expect(config).toContain("      x-amc-lease: ${env:AMC_OTLP_LEASE}");
  const scope = { workspace, project: "recipe", agent: "collector-agent" };
  const leaseFile = join(workspace, "collector.lease");
  writeTraceLease(scope, leaseFile, false);
  const token = readFileSync(leaseFile, "utf8").trim();
  const since = Date.now();
  const trace = "a1".repeat(16), span = "b2".repeat(8);
  const start = BigInt(since) * 1_000_000n;
  const body = { resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "recipe-service" } }] },
    scopeSpans: [{ scope: { name: "recipe" }, spans: [{ traceId: trace, spanId: span, name: "recipe.span", kind: 1,
      startTimeUnixNano: start.toString(), endTimeUnixNano: (start + 1_000_000n).toString() }] }] }] };
  const response = await fetch(`${base}/v1/traces`, { method: "POST", body: new Uint8Array(gzipSync(JSON.stringify(body))),
    headers: { "content-type": "application/json", "content-encoding": "gzip", "x-amc-lease": token } });
  expect(response.status).toBe(200);
  expect(response.headers.get("x-amc-otlp-recorded")).toBe("1");
  const receipt = firstTraceReceipt({ ...scope, trace, span, since, synthetic: false, region: null });
  expect(receipt).toMatchObject({ traceId: trace, spanId: span, trustTier: "SELF_REPORTED", traffic: "unclassified",
    integrity: "signed-row-and-sealed-session" });
});
