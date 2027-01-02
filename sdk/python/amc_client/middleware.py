"""Application adapters for metadata-only, self-reported AMC evidence.

The default creates one sealed session per event. Supply a session_id to group
several events, then finish the group after all requests have drained.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from typing import Any, Callable

from .client import AMCBridgeResponse, AMCClient

try:
    from langchain_core.callbacks import BaseCallbackHandler
except ModuleNotFoundError as exc:
    if exc.name != "langchain_core":
        raise

    class BaseCallbackHandler:  # type: ignore[no-redef]
        """Permit use with manually forwarded callbacks without installing LangChain."""


_LOG = logging.getLogger(__name__)
_EXCLUDED = frozenset({"/health", "/healthz", "/readyz", "/metrics"})
_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD", "TRACE", "CONNECT"})


class _Reporter:
    def __init__(
        self, bridge_url: str | None = None, token: str | None = None, session_id: str | None = None,
        *, timeout: float = 3.0,
    ):
        if session_id is not None and (
            not isinstance(session_id, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}", session_id)
        ):
            raise ValueError("Use a short session_id starting with a letter or number, or omit it.")
        self.client = AMCClient(bridge_url=bridge_url, token=token, timeout=timeout)
        self.session_id = session_id

    def _record(self, event: str, payload: dict) -> None:
        # These are observations from the app. A missing acknowledgement is a
        # delivery problem. Never log a token, payload, response body or exception.
        try:
            reply = self.client.report_evidence(
                session_id=str(uuid.uuid4()) if self.session_id is None else self.session_id,
                event_type=event, payload=payload, complete=self.session_id is None,
            )
            if reply.ok and isinstance(reply.body, dict) and reply.body.get("received") is True and reply.body.get("eventId"):
                return
            _LOG.warning("AMC evidence delivery failed for %s (HTTP %d).", event, reply.status)
        except Exception:
            _LOG.warning("AMC evidence delivery failed for %s. Check the Bridge connection and reporting lease.", event)

    def finish(self) -> AMCBridgeResponse:
        """Seal an explicitly grouped session. The caller checks the response."""
        if self.session_id is None:
            raise ValueError("Only a named reporting session needs finish().")
        return self.client.report_evidence(self.session_id, "report_finished", {}, complete=True)

    def _request(self, method: str, status: int, start: float, correlation: str, interrupted: bool = False) -> None:
        self._record("api_request", {
            "method": method if method in _METHODS else "OTHER",
            "status": status, "correlation_id": correlation,
            "latency_ms": round((time.monotonic() - start) * 1000, 2),
            "interrupted": interrupted,
        })


class _WebReporter(_Reporter):
    def __init__(
        self, app: Any, bridge_url: str | None = None, token: str | None = None,
        session_id: str | None = None, exclude_paths: list[str] | None = None,
        *, timeout: float = 3.0,
    ):
        super().__init__(bridge_url, token, session_id, timeout=timeout)
        self.app = app
        self.exclude_paths = _EXCLUDED if exclude_paths is None else frozenset(exclude_paths)


class AMCFastAPIMiddleware(_WebReporter):
    """ASGI middleware for FastAPI. Report after streaming without retaining the response."""

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http" or scope.get("path") in self.exclude_paths:
            await self.app(scope, receive, send)
            return

        correlation = str(uuid.uuid4())
        start = time.monotonic()
        status = 500
        interrupted = True

        async def forward(message: dict) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                header = b"x-amc-correlation-id"
                headers = [(k, v) for k, v in message.get("headers", []) if k.lower() != header]
                message = {**message, "headers": [*headers, (header, correlation.encode())]}
            await send(message)

        try:
            await self.app(scope, receive, forward)
            interrupted = False
        finally:
            await asyncio.to_thread(self._request, scope.get("method", ""), status, start, correlation, interrupted)


class AMCFlaskMiddleware(_WebReporter):
    """Report a request when Flask prepares a response. No URL, body or user identity is sent."""

    def __init__(self, app: Any, *args: Any, **kwargs: Any):
        super().__init__(app, *args, **kwargs)
        app.before_request(self._before_request)
        app.after_request(self._after_request)

    def _before_request(self) -> None:
        from flask import g, request

        if request.path not in self.exclude_paths:
            g.amc_start_time = time.monotonic()
            g.amc_correlation_id = str(uuid.uuid4())

    def _after_request(self, response: Any) -> Any:
        from flask import g, request

        if hasattr(g, "amc_start_time"):
            response.headers["x-amc-correlation-id"] = g.amc_correlation_id
            self._request(request.method, response.status_code, g.amc_start_time, g.amc_correlation_id)
        return response


class AMCLangChainCallback(_Reporter, BaseCallbackHandler):
    """Capture event types and counts. Never send prompts, tool arguments, results or exception text."""

    def _callback(self, event: str, run_id: Any, **counts: int) -> None:
        data: dict[str, Any] = dict(counts)
        if isinstance(run_id, uuid.UUID):
            data["run_id"] = str(run_id)
        self._record(event, data)

    def on_llm_start(self, serialized: dict, prompts: list, **kwargs: Any) -> None:
        self._callback("llm_start", kwargs.get("run_id"), prompt_count=len(prompts))

    def on_chat_model_start(self, serialized: dict, messages: list, **kwargs: Any) -> None:
        self._callback("llm_start", kwargs.get("run_id"), prompt_count=len(messages))

    def on_llm_end(self, response: Any, **kwargs: Any) -> None:
        generations = getattr(response, "generations", None)
        usage = getattr(response, "llm_output", None)
        tokens = usage.get("token_usage") if isinstance(usage, dict) else None
        total = tokens.get("total_tokens") if isinstance(tokens, dict) else None
        self._callback("llm_end", kwargs.get("run_id"),
                       generation_count=len(generations) if isinstance(generations, list) else 0,
                       **({"total_tokens": total} if type(total) is int and total >= 0 else {}))

    def on_llm_error(self, error: BaseException, **kwargs: Any) -> None:
        self._callback("llm_error", kwargs.get("run_id"))

    def on_tool_start(self, serialized: dict, input_str: str, **kwargs: Any) -> None:
        self._callback("tool_start", kwargs.get("run_id"), input_length=len(input_str) if isinstance(input_str, str) else 0)

    def on_tool_end(self, output: Any, **kwargs: Any) -> None:
        self._callback("tool_end", kwargs.get("run_id"), output_length=len(output) if isinstance(output, str) else 0)

    def on_tool_error(self, error: BaseException, **kwargs: Any) -> None:
        self._callback("tool_error", kwargs.get("run_id"))
