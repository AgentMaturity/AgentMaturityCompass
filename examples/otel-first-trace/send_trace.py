"""Send a synthetic SDK span twice and print only its selectors for the AMC readback."""
import argparse
import json
from datetime import datetime, timezone

from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExportResult
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

parser = argparse.ArgumentParser()
parser.add_argument("transport", choices=("grpc", "http-protobuf"))
args = parser.parse_args()

if args.transport == "grpc":
    from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter

    exporter = OTLPSpanExporter(endpoint="127.0.0.1:4317", insecure=True, timeout=5)
else:
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

    exporter = OTLPSpanExporter(endpoint="http://127.0.0.1:4318/v1/traces", timeout=5)

since = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
provider = TracerProvider()
capture = InMemorySpanExporter()
provider.add_span_processor(SimpleSpanProcessor(capture))
try:
    with provider.get_tracer("amc-onboarding").start_as_current_span("amc.first-trace") as span:
        span.set_attribute("openinference.span.kind", "TOOL")
        span.set_attribute("amc.private.example", "SYNTHETIC-CONTENT-FOR-PROJECTION-CHECK")
        context = span.get_span_context()
    batch = capture.get_finished_spans()
    for attempt in range(2):
        if exporter.export(batch) is not SpanExportResult.SUCCESS:
            raise SystemExit("The loopback collector did not acknowledge this export.")
    print(json.dumps({"transport": args.transport, "since": since, "traceId": format(context.trace_id, "032x"),
                      "spanId": format(context.span_id, "016x"), "attempts": 2, "uniqueSpans": len(batch)}))
finally:
    exporter.shutdown()
    provider.shutdown()
