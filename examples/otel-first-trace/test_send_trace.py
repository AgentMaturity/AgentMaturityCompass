"""Exercise the standalone sender with real SDK exporters and loopback receivers."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import unittest
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import grpc
from opentelemetry.proto.collector.trace.v1 import trace_service_pb2 as wire
from opentelemetry.proto.collector.trace.v1 import trace_service_pb2_grpc as service

SENDER = Path(__file__).with_name("send_trace.py")
MARKER = "should-stay-in-the-invoking-shell"


@contextmanager
def http_receiver(
    bodies: list[bytes], headers: list[str], redirect_to: str | None = None
) -> Iterator[int]:
    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            headers.append(str(self.headers))
            bodies.append(self.rfile.read(int(self.headers["Content-Length"])))
            if redirect_to is None:
                self.send_response(200)
            else:
                self.send_response(307)
                self.send_header("Location", redirect_to)
            self.end_headers()

        def log_message(self, *_args: object) -> None:
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def send(transport: str, port: int) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    env.update(
        OTEL_SDK_DISABLED="true",
        OTEL_TRACES_SAMPLER="always_off",
        OTEL_RESOURCE_ATTRIBUTES=f"secret={MARKER}",
        OTEL_EXPORTER_OTLP_HEADERS=f"x-generic={MARKER}",
        OTEL_EXPORTER_OTLP_TRACES_HEADERS=f"x-custom={MARKER}",
    )
    # Any proxy-aware client would fail to connect to the fixture.
    env.update(
        {
            key: "http://127.0.0.1:1"
            for key in (
                "http_proxy",
                "HTTP_PROXY",
                "all_proxy",
                "ALL_PROXY",
                "grpc_proxy",
            )
        }
    )
    env.update(NO_PROXY="", no_proxy="", no_grpc_proxy="")
    return subprocess.run(
        [sys.executable, str(SENDER), transport, "--port", str(port)],
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )


class FixtureTest(unittest.TestCase):
    def check_exports(
        self,
        result: subprocess.CompletedProcess[str],
        batches: list[bytes],
        headers: list[str],
    ) -> None:
        self.assertEqual(result.returncode, 0, result.stderr)
        selectors = json.loads(result.stdout)
        self.assertEqual(selectors["uniqueSpans"], 1)
        self.assertEqual(selectors["attempts"], 2)
        self.assertEqual(len(batches), 2)
        self.assertEqual(batches[0], batches[1])
        self.assertNotIn(MARKER.encode(), batches[0])
        self.assertNotIn(MARKER, "".join(headers))
        message = wire.ExportTraceServiceRequest.FromString(batches[0])
        spans = [
            s
            for r in message.resource_spans
            for scope in r.scope_spans
            for s in scope.spans
        ]
        self.assertEqual(len(spans), 1)
        self.assertEqual(spans[0].trace_id.hex(), selectors["traceId"])
        self.assertEqual(spans[0].span_id.hex(), selectors["spanId"])

    def test_http_exports_one_span_twice_without_environment_credentials(self) -> None:
        bodies: list[bytes] = []
        headers: list[str] = []
        with http_receiver(bodies, headers) as port:
            result = send("http-protobuf", port)
        self.check_exports(result, bodies, headers)

    def test_grpc_exports_one_span_twice_without_environment_credentials(self) -> None:
        batches: list[bytes] = []
        headers: list[str] = []

        class Receiver(service.TraceServiceServicer):
            def Export(
                self,
                request: wire.ExportTraceServiceRequest,
                context: grpc.ServicerContext,
            ) -> wire.ExportTraceServiceResponse:
                batches.append(request.SerializeToString())
                headers.append(str(context.invocation_metadata()))
                return wire.ExportTraceServiceResponse()

        with ThreadPoolExecutor(max_workers=1) as pool:
            server = grpc.server(pool)
            service.add_TraceServiceServicer_to_server(Receiver(), server)
            port = server.add_insecure_port("127.0.0.1:0")
            server.start()
            try:
                result = send("grpc", port)
            finally:
                server.stop(0).wait()
        self.check_exports(result, batches, headers)

    def test_empty_capture_stops_before_export(self) -> None:
        # Simulate an SDK processor silently dropping the span.
        from unittest.mock import patch

        from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
            InMemorySpanExporter,
        )
        from send_trace import main

        sent: list[bytes] = []
        with ExitStack() as stack:
            port = stack.enter_context(http_receiver(sent, []))
            argv = [str(SENDER), "http-protobuf", "--port", str(port)]
            stack.enter_context(patch.dict(os.environ))
            stack.enter_context(patch.object(sys, "argv", argv))
            stack.enter_context(
                patch.object(
                    InMemorySpanExporter, "get_finished_spans", return_value=()
                )
            )
            with self.assertRaisesRegex(SystemExit, "did not capture"):
                main()
        self.assertEqual(sent, [])

    def test_http_rejects_redirect_without_forwarding_span(self) -> None:
        forwarded: list[bytes] = []
        first: list[bytes] = []
        with http_receiver(forwarded, []) as other_port:
            location = f"http://127.0.0.1:{other_port}/redirected"
            with http_receiver(first, [], location) as port:
                result = send("http-protobuf", port)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("did not acknowledge", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(len(first), 1)
        self.assertEqual(forwarded, [])


if __name__ == "__main__":
    unittest.main()
