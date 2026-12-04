"""Send one synthetic SDK span twice to a loopback collector."""

import argparse
import json
import os
from datetime import datetime, timezone

import requests


def reject_redirect(response: requests.Response, **_kwargs: object) -> None:
    if 300 <= response.status_code < 400:
        raise requests.RequestException("The loopback collector returned a redirect.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("transport", choices=("grpc", "http-protobuf"))
    parser.add_argument("--port", type=int, help="override the loopback collector port")
    args = parser.parse_args()
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")

    # This standalone fixture must not inherit application credentials, resource
    # attributes, sampling settings or exporter plugins from the invoking shell.
    for name in tuple(os.environ):
        if name.startswith(("OTEL_", "_OTEL_")):
            del os.environ[name]

    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExportResult
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
        InMemorySpanExporter,
    )

    if args.transport == "grpc":
        from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import (
            OTLPSpanExporter,
        )

        exporter = OTLPSpanExporter(
            endpoint=f"127.0.0.1:{args.port or 4317}",
            insecure=True,
            timeout=5,
            channel_options=(("grpc.enable_http_proxy", 0),),
        )
    else:
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import (
            OTLPSpanExporter,
        )

        session = requests.Session()
        session.trust_env = False
        session.hooks["response"].append(reject_redirect)
        exporter = OTLPSpanExporter(
            endpoint=f"http://127.0.0.1:{args.port or 4318}/v1/traces",
            timeout=5,
            session=session,
        )

    since = (
        datetime.now(timezone.utc)  # noqa: UP017 - SDK 1.38 also supports Python 3.9 and 3.10.
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )
    provider = TracerProvider()
    capture = InMemorySpanExporter()
    provider.add_span_processor(SimpleSpanProcessor(capture))
    try:
        with provider.get_tracer("amc-onboarding").start_as_current_span(
            "amc.first-trace"
        ) as span:
            span.set_attribute("openinference.span.kind", "TOOL")
            span.set_attribute(
                "amc.private.example", "SYNTHETIC-CONTENT-FOR-PROJECTION-CHECK"
            )
            context = span.get_span_context()
        batch = capture.get_finished_spans()
        if len(batch) != 1 or batch[0].context != context or not context.is_valid:
            raise SystemExit("The SDK did not capture the expected synthetic span.")

        for _ in range(2):
            if exporter.export(batch) is not SpanExportResult.SUCCESS:
                raise SystemExit(
                    "The loopback collector did not acknowledge this export."
                )
        print(
            json.dumps(
                {
                    "transport": args.transport,
                    "since": since,
                    "traceId": format(context.trace_id, "032x"),
                    "spanId": format(context.span_id, "016x"),
                    "attempts": 2,
                    "uniqueSpans": len(batch),
                }
            )
        )
    except requests.RequestException as error:
        raise SystemExit(
            "The loopback collector did not acknowledge this export."
        ) from error
    finally:
        exporter.shutdown()
        provider.shutdown()


if __name__ == "__main__":
    main()
