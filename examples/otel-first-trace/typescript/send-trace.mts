// Exports one finished SDK span twice to the selected loopback receiver.
import { strict as assert } from "node:assert";
import { credentials } from "@grpc/grpc-js";
import { SpanStatusCode } from "@opentelemetry/api";
import { OTLPTraceExporter as GrpcExporter } from "@opentelemetry/exporter-trace-otlp-grpc";
import { OTLPTraceExporter as HttpExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { InMemorySpanExporter, SimpleSpanProcessor, type SpanExporter } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

const [transport, portArgument] = process.argv.slice(2);
assert(transport === "grpc" || transport === "http-protobuf", "Choose grpc or http-protobuf.");
const port = Number(portArgument ?? (transport === "grpc" ? 4317 : 4318));
assert(Number.isInteger(port) && port >= 1 && port <= 65535, "Invalid loopback port.");
const endpoint = "http://127.0.0.1:" + port;
const memory = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(memory)] });
const remote: SpanExporter =
  transport === "grpc"
    ? new GrpcExporter({ url: endpoint, credentials: credentials.createInsecure(), timeoutMillis: 5000 })
    : new HttpExporter({ url: endpoint + "/v1/traces", timeoutMillis: 5000 });
try {
  const since = Date.now();
  const span = provider.getTracer("amc.typescript.fixture").startSpan("synthetic SDK fixture");
  span.setAttribute("openinference.span.kind", "TOOL");
  span.setAttribute("gen_ai.usage.input_tokens", 0);
  span.setStatus({ code: SpanStatusCode.ERROR });
  const { traceId, spanId } = span.spanContext();
  span.end();
  await provider.forceFlush();
  const finished = memory.getFinishedSpans();
  assert.equal(finished.length, 1);
  for (let attempt = 0; attempt < 2; attempt++) {
    await new Promise<void>((resolve, reject) =>
      remote.export(finished, (result) => {
        if (result.code === 0) resolve();
        else reject(new Error("The collector did not acknowledge the export."));
      })
    );
  }
  console.log(JSON.stringify({ transport, since, traceId, spanId, attempts: 2 }));
} finally {
  await remote.shutdown();
  await provider.shutdown();
}
