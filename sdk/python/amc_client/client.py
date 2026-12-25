"""
AMC Bridge client for Python

A Python client for the AMC Bridge HTTP API. Provides typed access to supported
provider endpoints (OpenAI, Anthropic, Gemini, OpenRouter, xAI, local),
telemetry reporting, evidence hashing, and secret redaction.

Usage:
    from amc_client import AMCClient

    client = AMCClient(bridge_url="http://localhost:3212", token="your-token")
    response = client.openai_chat({"model": "gpt-4", "messages": [{"role": "user", "content": "Hello"}]})
    print(response.body)

Environment variables:
    AMC_BRIDGE_URL: Bridge server URL (default: http://localhost:3212)
    AMC_TOKEN: Authentication token
    AMC_WORKSPACE_ID: Optional workspace identifier
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import unicodedata
import uuid
import urllib.error
import urllib.request
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Union

from amc_sdk import __version__


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# ---------------------------------------------------------------------------
# Types
# ---------------------------------------------------------------------------

@dataclass
class AMCBridgeResponse:
    """Wrapper for Bridge API responses."""
    status: int
    body: Any = field(repr=False)
    request_id: Optional[str] = None
    receipt: Optional[str] = field(default=None, repr=False)
    correlation_id: Optional[str] = None
    deprecated: bool = False
    sunset: Optional[str] = None
    warning: Optional[str] = None
    body_sha256: Optional[str] = None
    content_type: Optional[str] = None
    output_validation: Optional[str] = None

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300


@dataclass
class AMCClientConfig:
    """Configuration for the AMC client."""
    bridge_url: str = ""
    token: str = field(default="", repr=False)
    workspace_id: Optional[str] = None
    timeout: float = 30.0
    verify_ssl: bool = True


# ---------------------------------------------------------------------------
# Redaction & Hashing utilities
# ---------------------------------------------------------------------------

_SECRET_PATTERNS: List[re.Pattern] = [
    re.compile(r"-----BEGIN (?P<label>(?:[A-Z0-9-]+ )?PRIVATE KEY)-----.*?(?:-----END (?P=label)-----|\Z)", re.S),
    re.compile(r"sk-[A-Za-z0-9_-]{10,}"),
    re.compile(r"bearer\s+[A-Za-z0-9._~+/-]+=*", re.IGNORECASE),
    re.compile(r"(?:api|secret|token|key|password|passphrase)\s*[:=]\s*[A-Za-z0-9._~+/-]+=*", re.IGNORECASE),
]


def redact_text(text: str) -> str:
    """Remove secret-like patterns from text."""
    result = text
    for pattern in _SECRET_PATTERNS:
        result = pattern.sub("[REDACTED]", result)
    return result


_CREDENTIAL_FIELD = re.compile(
    r"(?:passwords?|passwd|passphrase|secrets?|secretkey|privatekey|accesskey|"
    r"apikeys?|token|pwd|authorization|cookies?|credentials?)$"
)
_PAGE_CURSOR = re.compile(r"(?:^|_)(?:page|next|prev|previous|continuation|cursor|sync|resume|start|marker|pagination)_token$")


def _credential_field(key: str) -> bool:
    # Decode field names for classification only. Preserve the original wire key.
    for _ in range(8):
        decoded = urllib.parse.unquote(key)
        if decoded == key:
            break
        key = decoded
    folded = unicodedata.normalize("NFKC", key)
    words = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", folded)
    words = re.sub(r"[^a-z0-9]+", "_", words.casefold()).strip("_")
    return bool(not _PAGE_CURSOR.search(words) and _CREDENTIAL_FIELD.search(words.replace("_", "")))


def _mask_lease(value: str, token: str) -> str:
    # A short development label inside a word is not enough to identify a lease.
    if token and (value == token or len(token) >= 8):
        return value.replace(token, "[REDACTED]")
    return value


def _report_identifier(value: str, token: str) -> str:
    # Replacing a sensitive identifier with a shared label could merge sessions.
    if not isinstance(value, str) or redact_text(value) != value or _mask_lease(value, token) != value:
        raise ValueError("Use a report identifier without credentials.")
    return value


def _redact_report(value: Any, token: str) -> Any:
    """Mask complete credential fields before JSON encoding and preserve neighboring metadata."""
    if isinstance(value, str):
        return _mask_lease(redact_text(value), token)
    if isinstance(value, (tuple, list)):
        return [_redact_report(item, token) for item in value]
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError("Report field names must be strings.")
            name = _redact_report(key, token)
            if name in result:
                raise ValueError("Redaction would merge fields. Use non-sensitive field names.")
            result[name] = "[REDACTED]" if _credential_field(key) else _redact_report(item, token)
        return result
    return value


def hash_value(value: Union[str, dict, list]) -> str:
    """SHA256 hash of a value (string or JSON-serializable object)."""
    if isinstance(value, str):
        data = value
    else:
        data = json.dumps(value, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def _assert_no_self_scoring(payload: dict) -> None:
    """Prevent the SDK from scoring its own outputs."""
    messages = payload.get("messages", [])
    for msg in messages:
        content = msg.get("content", "")
        if isinstance(content, str) and "amc_self_score" in content.lower():
            raise ValueError(
                "Self-scoring detected: AMC SDK cannot be used to score its own outputs."
            )


# ---------------------------------------------------------------------------
# AMCClient
# ---------------------------------------------------------------------------

class AMCClient:
    """
    Python client for the AMC Bridge HTTP API.

    Supports all provider endpoints (OpenAI, Anthropic, Gemini, OpenRouter,
    xAI, local), telemetry, and evidence utilities.

    Args:
        bridge_url: Bridge server URL. Falls back to AMC_BRIDGE_URL env var.
        token: Authentication token. Falls back to AMC_TOKEN env var.
        workspace_id: Optional workspace identifier.
        timeout: HTTP request timeout in seconds (default: 30).
        verify_ssl: Whether to verify SSL certificates (default: True).
    """

    def __init__(
        self,
        bridge_url: Optional[str] = None,
        token: Optional[str] = None,
        workspace_id: Optional[str] = None,
        timeout: float = 30.0,
        verify_ssl: bool = True,
    ):
        self.bridge_url = (bridge_url or os.getenv("AMC_BRIDGE_URL", "http://localhost:3212")).rstrip("/")
        self.token = token or os.getenv("AMC_TOKEN", "")
        self.workspace_id = workspace_id or os.getenv("AMC_WORKSPACE_ID")
        self.timeout = timeout
        self.verify_ssl = verify_ssl

        if not self.bridge_url:
            raise ValueError(
                "bridge_url is required. Set AMC_BRIDGE_URL env var or pass bridge_url parameter."
            )

    @classmethod
    def from_env(cls, **kwargs) -> "AMCClient":
        """Create a client using AMC_* environment variables with optional overrides."""
        return cls(**kwargs)

    def _headers(self, correlation_id: Optional[str] = None, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        """Build request headers."""
        headers: Dict[str, str] = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.token}",
            "x-amc-correlation-id": correlation_id or str(uuid.uuid4()),
            "x-amc-sdk-name": "amc-sdk",
            "x-amc-sdk-version": __version__,
        }
        if self.workspace_id:
            headers["x-amc-workspace-id"] = self.workspace_id
        if extra:
            reserved = {name.lower() for name in headers} | {
                "host", "content-length", "transfer-encoding", "cookie", "x-amc-lease",
                "x-amc-workspace-id", "proxy-authorization", "x-amc-admin-token",
            }
            if any(name.strip().lower() in reserved for name in extra):
                raise ValueError("Extra headers cannot override routing, identity or request metadata.")
            headers.update(extra)
        return headers

    def _call_bridge(
        self,
        path: str,
        payload: dict,
        correlation_id: Optional[str] = None,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> AMCBridgeResponse:
        """Send one JSON request directly to the configured Bridge and hash the actual reply."""
        if not isinstance(self.token, str) or not re.fullmatch(r"[!-~]+", self.token):
            raise ValueError("Supply a scoped AMC lease in AMC_TOKEN.")
        address = urllib.parse.urlsplit(self.bridge_url)
        local = address.hostname in {"127.0.0.1", "localhost", "::1"}
        if not address.hostname or address.username is not None or address.password is not None or address.query or address.fragment:
            raise ValueError("Use a Bridge address without credentials, a query or a fragment.")
        if address.scheme != "https" and not (address.scheme == "http" and local):
            raise ValueError("Use HTTPS to connect to AMC outside this computer.")
        if self.verify_ssl is not True:
            raise ValueError("The AMC Bridge requires certificate verification.")
        request = urllib.request.Request(
            self.bridge_url + path,
            data=json.dumps(payload, allow_nan=False).encode("utf-8"),
            headers=self._headers(correlation_id, extra_headers),
            method="POST",
        )
        # A lease belongs to one Bridge. A redirect is a response, never permission
        # to send credentials to a different address. Keep local requests off proxies.
        handlers = [_NoRedirect()]
        if local:
            handlers.append(urllib.request.ProxyHandler({}))
        opener = urllib.request.build_opener(*handlers)
        try:
            response = opener.open(request, timeout=self.timeout)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            raw = response.read()
            headers = response.headers or {}
            content_type = headers.get("content-type")
            mime = (content_type or "").split(";", 1)[0].strip().lower()
            if (path == "/bridge/openai/v1/audio/speech" and 200 <= response.code < 300
                    and (mime.startswith("audio/") or mime in {"", "application/octet-stream"})):
                body = raw
            else:
                try:
                    body = json.loads(raw)
                except ValueError:
                    body = raw.decode("utf-8", errors="replace")
            return AMCBridgeResponse(
                status=response.code,
                body=body,
                body_sha256=hashlib.sha256(raw).hexdigest(),
                content_type=content_type,
                output_validation=headers.get("x-amc-output-validation"),
                request_id=headers.get("x-amc-bridge-request-id"),
                receipt=headers.get("x-amc-receipt"),
                correlation_id=headers.get("x-amc-correlation-id"),
                deprecated=headers.get("deprecation", "").lower() == "true",
                sunset=headers.get("sunset"),
                warning=headers.get("warning"),
            )

    # ── Provider methods ──────────────────────────────────────────────

    def openai_chat(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a chat completion request via OpenAI provider."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openai/v1/chat/completions", payload, **kwargs)

    def openai_responses(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a request to the OpenAI responses endpoint."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openai/v1/responses", payload, **kwargs)

    def openai_batches(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a request to the OpenAI batches endpoint."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openai/v1/batches", payload, **kwargs)

    def openai_embeddings(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Request a vector for text."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openai/v1/embeddings", payload, **kwargs)

    def openai_images(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Request one generated image."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openai/v1/images/generations", payload, **kwargs)

    def openai_audio_speech(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Request speech. Successful audio is returned as bytes."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openai/v1/audio/speech", payload, **kwargs)

    def anthropic_messages(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a messages request via Anthropic provider."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/anthropic/v1/messages", payload, **kwargs)

    def gemini_generate_content(self, model: str, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a generateContent request via Gemini provider."""
        _assert_no_self_scoring(payload)
        model_path = urllib.parse.quote(model, safe="")
        return self._call_bridge(
            f"/bridge/gemini/v1beta/models/{model_path}:generateContent", payload, **kwargs
        )

    def openrouter_chat(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a chat completion request via OpenRouter provider."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/openrouter/v1/chat/completions", payload, **kwargs)

    def xai_chat(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a chat completion request via xAI/Grok provider."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/xai/v1/chat/completions", payload, **kwargs)

    def local_chat(self, payload: dict, **kwargs) -> AMCBridgeResponse:
        """Send a chat completion request via local (OpenAI-compatible) provider."""
        _assert_no_self_scoring(payload)
        return self._call_bridge("/bridge/local/v1/chat/completions", payload, **kwargs)

    # ── Telemetry ─────────────────────────────────────────────────────

    def report_evidence(
        self,
        session_id: str,
        event_type: str,
        payload: dict,
        *,
        complete: bool = False,
    ) -> AMCBridgeResponse:
        """Store application-supplied metadata using a bridge:report lease.

        Set complete on the final report to seal the session. The event remains
        self-reported. Never include credentials, prompts or customer records.
        """
        return self._call_bridge("/bridge/evidence", {
            "session_id": _report_identifier(session_id, self.token),
            "event_type": _report_identifier(event_type, self.token),
            "payload": _redact_report(payload, self.token), "complete": complete,
        })

    def report_telemetry(
        self,
        session_id: str,
        event_type: str,
        payload: Union[str, dict],
        *,
        correlation_id: Optional[str] = None,
        run_id: Optional[str] = None,
        provider: Optional[str] = None,
    ) -> AMCBridgeResponse:
        """Report a process lifecycle or output event. For application metadata use report_evidence."""
        body: Dict[str, Any] = {
            "sessionId": _report_identifier(session_id, self.token),
            "eventType": _report_identifier(event_type, self.token),
            "payload": _redact_report(payload, self.token),
        }
        if correlation_id:
            body["correlationId"] = _report_identifier(correlation_id, self.token)
        if run_id:
            body["runId"] = _report_identifier(run_id, self.token)
        if provider:
            body["provider"] = _report_identifier(provider, self.token)

        return self._call_bridge("/bridge/telemetry", body)

    def report_output(
        self,
        session_id: str,
        value: Union[str, dict],
        *,
        provider: Optional[str] = None,
        run_id: Optional[str] = None,
    ) -> AMCBridgeResponse:
        """Report agent output as a telemetry event."""
        return self.report_telemetry(
            session_id=session_id,
            event_type="agent_stdout",
            payload=value,
            run_id=run_id,
            provider=provider,
        )

    # ── Evidence utilities ────────────────────────────────────────────

    @staticmethod
    def output_hash(value: Union[str, dict, list]) -> str:
        """Compute SHA256 hash of output for evidence verification."""
        return hash_value(value)

    @staticmethod
    def redact(text: str) -> str:
        """Redact secret-like patterns from text."""
        return redact_text(text)


# ---------------------------------------------------------------------------
# Factory
# ---------------------------------------------------------------------------

def create_amc_client(
    bridge_url: Optional[str] = None,
    token: Optional[str] = None,
    workspace_id: Optional[str] = None,
    **kwargs,
) -> AMCClient:
    """Create an AMCClient instance with optional configuration."""
    return AMCClient(
        bridge_url=bridge_url,
        token=token,
        workspace_id=workspace_id,
        **kwargs,
    )
