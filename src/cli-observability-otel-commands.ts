/**
 * `amc observe otel-preview` (SH-OBS-01): fold one recorded session into the exact OTLP/HTTP JSON bodies the exporter
 * would send, with no network. Endpoints are shown as host only; header values are never printed.
 */
import type { Command } from "commander";
import chalk from "chalk";

interface PreviewOptions { session: string; json?: boolean }
interface SetupScopeOptions { project: string; agent: string; region?: string }
function withScope(command: Command): Command {
  return command.requiredOption("--project <id>", "authenticated projection project")
    .requiredOption("--agent <id>", "authenticated agent")
    .option("--region <code>", "issuer-bound OTLP receiver routing region");
}
function scope(opts: SetupScopeOptions) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(opts.agent)) throw new Error("Supply a lowercase AMC agent ID of up to 64 characters.");
  return { workspace: process.cwd(), project: opts.project, agent: opts.agent, region: opts.region };
}
function startTime(input: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(input) || !Number.isFinite(Date.parse(input))) {
    throw new Error("Use a UTC receipt start such as 2026-12-03T10:00:00.000Z.");
  }
  return Date.parse(input);
}
function output(value: unknown): void { process.stdout.write(JSON.stringify(value, null, 2) + "\n"); }

function registerOtelSetup(observe: Command): void {
  const setup = observe.command("otel-setup").description("Inspect instrumentation, route traces locally and verify retained evidence");
  setup.command("inspect").option("--app <directory>", "selected application root", ".")
    .description("Inspect bounded manifests and registration hints without running the app")
    .action(async (opts: { app: string }) => {
      const { inspectOtlpApplication } = await import("./watch/otlpSetupInspect.js");
      output(inspectOtlpApplication(opts.app));
    });
  setup.command("collector-config").description("Print a loopback trace pipeline for Collector core 0.143.0")
    .action(async () => { const { traceCollectorConfig } = await import("./watch/otlpSetup.js"); process.stdout.write(traceCollectorConfig(process.cwd())); });
  withScope(setup.command("lease-file")).requiredOption("--out <path>", "exclusive new private credential file")
    .option("--link-sessions", "join reported conversations by a project-scoped digest without storing the original IDs")
    .option("--error-categories", "allow finite producer-declared categories on error spans")
    .option("--structured-retrieval-ranks", "allow bounded scores from structured or indexed documents on explicit retrieval operations")
    .option("--retrieval-ranks", "allow bounded document positions and numerical scores on retriever spans")
    .option("--synthetic", "mark this credential's records as synthetic examples")
    .description("Write a ten-minute project-scoped trace credential into a new owner-only file")
    .action(async (opts: SetupScopeOptions & { out: string; synthetic?: boolean; retrievalRanks?: boolean; structuredRetrievalRanks?: boolean; errorCategories?: boolean; linkSessions?: boolean }) => {
      const { writeTraceLease } = await import("./watch/otlpSetup.js");
      writeTraceLease({...scope(opts), linkSessions: opts.linkSessions, errorCategories: opts.errorCategories, retrievalRanks: opts.structuredRetrievalRanks ? "structured" : opts.retrievalRanks}, opts.out, opts.synthetic === true);
      output({ status: "credential-written", ...(opts.linkSessions ? {linkSessions:true} : {}), expiresInSeconds: 600, signal: "traces", scope: "hook:observe", project: opts.project, agent: opts.agent, region: opts.region });
    });
  withScope(setup.command("probe")).option("--trace-id <id>", "reuse this synthetic probe's trace ID")
    .option("--since <UTC>", "original probe start for a repeatable run").option("--fingerprint <sha256>", "independently trusted monitor fingerprint")
    .description("Submit a single synthetic span to local Studio and verify the matching signed receipt")
    .action(async (opts: SetupScopeOptions & { traceId?: string; since?: string; fingerprint?: string }) => {
      const { runFirstTraceProbe } = await import("./watch/otlpSetup.js");
      output(await runFirstTraceProbe(scope(opts), { trace: opts.traceId, since: opts.since === undefined ? undefined : startTime(opts.since), fingerprint: opts.fingerprint }));
    });
  withScope(setup.command("verify")).requiredOption("--trace-id <id>", "expected source trace ID")
    .requiredOption("--since <UTC>", "earliest acceptable receipt time").option("--span-id <id>", "expected source span ID")
    .option("--synthetic", "look for a synthetic example instead of application traffic")
    .option("--fingerprint <sha256>", "independently trusted monitor fingerprint")
    .description("Verify a signed retained trace from the selected project, agent and time window")
    .action(async (opts: SetupScopeOptions & { traceId: string; spanId?: string; since: string; synthetic?: boolean; fingerprint?: string }) => {
      const { projectionLeaseRoute } = await import("./watch/traceProjection.js");
      projectionLeaseRoute(opts.project, { region: opts.region });
      const { firstTraceReceipt, refusedTelemetry } = await import("./watch/otlpFirstReceipt.js");
      const receipt = firstTraceReceipt({ ...scope(opts), trace: opts.traceId, span: opts.spanId, since: startTime(opts.since),
        synthetic: opts.synthetic === true, fingerprint: opts.fingerprint });
      if (receipt) output({ status: "received", receipt });
      else {
        const refused = refusedTelemetry({ workspace: process.cwd(), agent: opts.agent, since: startTime(opts.since) });
        output({ status: "no-matching-receipt", signal: "traces", ...(refused.length > 0 ? { refused } : {}) });
        process.exitCode = 1;
      }
    });
}


export function registerOtelPreviewCommand(observe: Command): void {
  registerOtelSetup(observe);
  observe
    .command("otel-preview")
    .description("Print the OTLP traces and metrics a recorded native session would export (offline, GenAI span tree)")
    .requiredOption("--session <id>", "session id")
    .option("--json", "Print the OTLP request bodies as JSON")
    .action(async (opts: PreviewOptions) => {
      const { readNativeSessionEvents } = await import("./session/readNativeSessionEvents.js");
      const { NativeSpanFolder } = await import("./observability/nativeSessionSpans.js");
      const { ObservabilityOTELExporter, recordFoldOutput } = await import("./observability/otelExporter.js");
      const { endpointHostOnly, resolveOtelEnvConfig } = await import("./observability/otelEnvConfig.js");
      const events = readNativeSessionEvents(process.cwd(), opts.session);
      if (events.length === 0) {
        console.error(chalk.red(`No events found for session ${opts.session}.`));
        process.exitCode = 1;
        return;
      }
      const resolved = resolveOtelEnvConfig();
      // The preview always folds, even with export off: it shows what would be sent, against a default OTLP target.
      const targets = resolved.config.targets.length > 0 ? resolved.config.targets : [{ kind: "otlp" as const, endpoint: "http://127.0.0.1:4318" }];
      const exporter = new ObservabilityOTELExporter({ ...resolved.config, enabled: true, targets: targets.map((target) => ({ ...target, headers: {} })) });
      const folder = new NativeSpanFolder();
      // The drained output holds the spans still open at the last row (a crashed or `--keep-open` session), marked unterminated; the tree shows them too.
      const folded = [...events.map((event) => folder.ingest(event)).filter((output) => output !== null), folder.drain(events[events.length - 1]!.ts)];
      for (const output of folded) recordFoldOutput(exporter, output);
      const requests = exporter.previewRequests().map((request) => ({ ...request, endpoint: endpointHostOnly(request.endpoint) }));
      if (opts.json) {
        console.log(JSON.stringify({ sessionId: opts.session, export: resolved.config.enabled ? "enabled" : "disabled", disabledReason: resolved.disabledReason, requests }, null, 2));
        return;
      }
      console.log(chalk.bold(`OTel preview for session ${opts.session}`));
      console.log(chalk.gray(`  export ${resolved.config.enabled ? "enabled" : `disabled${resolved.disabledReason ? ` (${resolved.disabledReason})` : " (AMC_OTEL_ENABLED unset)"}`}`));
      const spans = folded.flatMap((output) => output.spans);
      const byParent = new Map<string | undefined, typeof spans>();
      for (const span of spans) byParent.set(span.parentSpanId, [...(byParent.get(span.parentSpanId) ?? []), span]);
      const print = (parent: string | undefined, depth: number): void => {
        for (const span of byParent.get(parent) ?? []) {
          const ms = (Number(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1e6).toFixed(0);
          const notes = span.attributes.filter((a) => ["amc.usage.status", "amc.cost.basis", "amc.turn.reason", "amc.tool.outcome", "error.type", "amc.span.unterminated"].includes(a.key))
            .map((a) => `${a.key}=${a.value.stringValue ?? a.value.boolValue ?? a.value.intValue ?? a.value.doubleValue}`).join(" ");
          console.log(`${"  ".repeat(depth + 1)}${span.name}  ${chalk.gray(`${ms} ms${notes ? `  ${notes}` : ""}`)}`);
          print(span.spanId, depth + 1);
        }
      };
      print(undefined, 0);
      const points = folded.flatMap((output) => output.metrics);
      console.log(chalk.bold(`  metrics: ${points.length} point(s)`));
      for (const point of points) console.log(`    ${point.name} ${point.value} ${point.unit}`);
      for (const request of requests) console.log(chalk.gray(`  ${request.signal} -> ${request.endpoint}`));
    });
}
