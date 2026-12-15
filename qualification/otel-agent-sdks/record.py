"""Observe only synthetic task metadata at the SDK, never a prompt, model request or credential."""
from importlib.metadata import version
import json
import os
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit

from opentelemetry import trace
from opentelemetry.sdk.trace import SpanProcessor

framework, credential, result = sys.argv[1:]
endpoint = urlsplit(os.environ["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"])
if endpoint.scheme != "http" or endpoint.hostname != "127.0.0.1" or endpoint.path != "/v1/traces":
    raise ValueError("the synthetic qualification requires a loopback Studio endpoint")
for package, expected in {
    "openai-agents": "0.27.0", "strands-agents": "1.69.0", "langgraph": "1.3.3",
    "langsmith": "0.16.12", "opentelemetry-exporter-otlp-proto-http": "1.46.1",
}.items():
    if version(package) != expected:
        raise ValueError(f"{package} expected {expected}")
os.environ["OTEL_EXPORTER_OTLP_HEADERS"] = "x-amc-lease=" + Path(credential).read_text().strip()
recorded = []


class Identity(SpanProcessor):
    """Record identifiers alongside the framework's normal exporter."""

    def on_end(self, span):
        attrs = span.attributes or {}
        recorded.append({
            "traceId": f"{span.context.trace_id:032x}",
            "spanId": f"{span.context.span_id:016x}",
            "parentSpanId": f"{span.parent.span_id:016x}" if span.parent else None,
            "operation": attrs.get("gen_ai.operation.name"),
            "sessionFields": [k for k in attrs if k.endswith(("thread_id", "conversation.id", "session.id"))],
            "semantic": attrs.get("openinference.span.kind"),
        })


if framework == "strands":
    from strands.telemetry.config import StrandsTelemetry
    from strands.telemetry.tracer import Tracer

    settings = StrandsTelemetry().setup_otlp_exporter()
    provider = trace.get_tracer_provider()
    provider.add_span_processor(Identity())
    tracer = Tracer()
    span = tracer.start_agent_span([], "fictional-review")
    child = tracer.start_tool_call_span(
        {"name": "list_missing", "toolUseId": "test-1", "input": {}}, parent_span=span
    )
    tracer.end_tool_call_span(child, {"toolUseId": "test-1", "status": "success", "content": []})
    tracer.end_agent_span(span)
else:
    os.environ["LANGSMITH_TRACING_MODE"] = "otel"
    os.environ["LANGSMITH_TRACING"] = "true"
    from langsmith import Client

    client = Client(tracing_mode="otel")
    assert client.otel_exporter is not None
    provider = trace.get_tracer_provider()
    provider.add_span_processor(Identity())
    if framework == "langgraph":
        from langchain_core.tracers.langchain import LangChainTracer, wait_for_all_tracers
        from langchain_core.tools import tool
        from langgraph.graph import StateGraph, START, END
        from typing_extensions import TypedDict

        class State(TypedDict):
            missing: int

        @tool
        def count_missing() -> int:
            """Count the missing fields in a synthetic record."""
            return 1

        graph = StateGraph(State)
        graph.add_node("check", lambda state: {"missing": count_missing.invoke({})})
        graph.add_edge(START, "check")
        graph.add_edge("check", END)
        run = graph.compile().invoke(
            {"missing": 0},
            config={"configurable": {"thread_id": "synthetic-source-session"},
                    "callbacks": [LangChainTracer(client=client)]},
        )
        assert run["missing"] == 1
        wait_for_all_tracers()
    elif framework == "openai":
        from agents import set_trace_processors, trace as agent_trace
        from agents.tracing import agent_span, function_span
        from langsmith.integrations.openai_agents_sdk import OpenAIAgentsTracingProcessor

        processor = OpenAIAgentsTracingProcessor(client=client)
        set_trace_processors([processor])
        with agent_trace("Synthetic record review", group_id="synthetic-source-session"):
            with agent_span(name="synthetic-review"):
                with function_span(name="count_missing"):
                    pass
        processor.force_flush()
    else:
        raise ValueError("unrecognized framework")
    client.flush()
    time.sleep(0.2)
if not provider.force_flush(15000):
    raise RuntimeError("the SDK exporter did not flush")
Path(result).write_text(json.dumps(recorded, indent=2) + "\n")
assert recorded, "the framework produced no spans"
