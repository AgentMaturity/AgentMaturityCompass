import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { issueLeaseForCli } from "../leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { studioBase } from "./otlpConnect.js";
import { sessionKeyForLease } from "./traceSessionLink.js";
import { projectionLeaseRoute } from "./traceProjection.js";
import { firstTraceReceipt, validateTraceSelector, type TraceReceiptQuery } from "./otlpFirstReceipt.js";

interface Scope { workspace: string; project: string; agent: string; region?: string; retrievalRanks?: boolean | "structured"; errorCategories?: boolean; linkSessions?: boolean }
function scopedLease(scope: Scope, synthetic: boolean) {
  return issueLeaseForCli({ workspace: scope.workspace, workspaceId: workspaceIdFromDirectory(scope.workspace),
    agentId: scope.agent, scopes: "hook:observe", routes: ["/hooks/otlp/v1/traces",
      projectionLeaseRoute(scope.project, {
        region: scope.region, retrievalRanks: scope.retrievalRanks, errorCategories: scope.errorCategories,
        sessionKeyId: scope.linkSessions ? sessionKeyForLease(scope.workspace) : undefined,
      })].join(","),
    models: "*", ttl: "10m", rpm: 60, tpm: 1, ...(synthetic ? { claimKind: "synthetic_example" } : {}) }).token;
}

/** An operator can inject the raw credential into the approved exporter without printing it in the terminal. */
export function writeTraceLease(scope: Scope, path: string, synthetic: boolean): void {
  const token = scopedLease(scope, synthetic);
  const fd = openSync(path, constants.O_WRONLY | constants.O_EXCL | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, token + "\n", "utf8"); } finally { closeSync(fd); }
}

const COLLECTOR_VERSION = "0.143.0";
export function traceCollectorConfig(workspace: string, collectorVersionOutput?: string): string {
  if (collectorVersionOutput !== undefined && !collectorVersionOutput.includes(COLLECTOR_VERSION)) {
    throw new Error("Collector differs from the fixture version");
  }
  return [
    "# OpenTelemetry Collector core v" + COLLECTOR_VERSION + ", one local trace pipeline per authorized project",
    "receivers:", "  otlp:", "    protocols:", "      grpc:", "        endpoint: 127.0.0.1:4317",
    "      http:", "        endpoint: 127.0.0.1:4318",
    "exporters:", "  otlphttp:", "    endpoint: " + studioBase(workspace),
    "    encoding: json", "    headers:", "      x-amc-lease: ${env:AMC_OTLP_LEASE}",
    "    sending_queue:", "      enabled: false", "    retry_on_failure:", "      enabled: false",
    "service:", "  telemetry:", "    logs:", "      level: warn", "    metrics:", "      level: none",
    "  pipelines:", "    traces:", "      receivers: [otlp]", "      exporters: [otlphttp]", ""
  ].join("\n");
}

const probeSpan = "0000000000000001";
export async function runFirstTraceProbe(scope: Scope, opts: { trace?: string; since?: number; fingerprint?: string }) {
  const trace = opts.trace ?? randomBytes(16).toString("hex");
  validateTraceSelector(trace);
  const since = opts.since ?? Date.now();
  if (!Number.isSafeInteger(since) || since < 0 || since > Date.now()) throw new Error("Probe start must be a valid past or current timestamp.");
  if (opts.trace && opts.since === undefined) throw new Error("Supply the original --since when reusing a trace ID.");
  const selector: TraceReceiptQuery = { ...scope, region: scope.region ?? null, trace, span: probeSpan, since, synthetic: true, fingerprint: opts.fingerprint };
  if (!existsSync(join(scope.workspace, ".amc", "evidence.sqlite"))) throw new Error("Initialize this workspace and start Studio before sending a probe.");
  return withControlFileLockAsync({ root: join(scope.workspace, ".amc"), name: "otel-first-trace", timeoutMs: 12000,
    operation: () => submitProbe(scope, selector) });
}

async function submitProbe(scope: Scope, selector: TraceReceiptQuery) {
  const { trace, since } = selector;
  const previous = firstTraceReceipt(selector);
  if (previous) {
    if (previous.observedAt !== new Date(since).toISOString()) throw new Error("This trace ID belongs to a different probe start.");
    return { status: "already-received", since: new Date(since).toISOString(), receipt: previous };
  }
  const timestamp = BigInt(since) * 1000000n;
  const body = { resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "amc-first-trace" } }] },
    scopeSpans: [{ scope: { name: "amc-first-trace" }, spans: [{ traceId: trace, spanId: probeSpan, name: "amc.first-trace", kind: 1,
      startTimeUnixNano: timestamp.toString(), endTimeUnixNano: (timestamp + 1000000n).toString(),
      attributes: [{ key: "amc.traffic.kind", value: { stringValue: "synthetic-replay" } }] }] }] }] };
  // Only the fixed local Studio endpoint may receive the bearer, including on redirects.
  const token = scopedLease(scope, true);
  const retry = " Retry the same probe with --trace-id " + trace + " --since " + new Date(since).toISOString() + ".";
  let response: Response;
  try {
    response = await fetch(studioBase(scope.workspace) + "/v1/traces", { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json", "x-amc-lease": token }, body: JSON.stringify(body) });
  } catch { throw new Error("Cannot reach the local receiver. Start Studio in this workspace and check its loopback port." + retry); }
  await response.body?.cancel();
  if (!response.ok) throw new Error("Local receiver returned HTTP " + response.status + ". Check the Studio workspace, transport and scoped lease." + retry);
  const receipt = firstTraceReceipt(selector);
  if (!receipt) throw new Error("The receiver acknowledged the request. The expected signed synthetic receipt is unavailable." + retry);
  return { status: "received", since: new Date(since).toISOString(), receipt };
}
