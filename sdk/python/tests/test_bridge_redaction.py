"""Source-only redaction fixtures. The examples are synthetic and never packaged."""

import json
from pathlib import Path

import pytest

from amc_client import AMCClient, redact_text


@pytest.mark.parametrize("label", ["PRIVATE KEY", "RSA PRIVATE KEY", "EC PRIVATE KEY", "ENCRYPTED PRIVATE KEY", "OPENSSH PRIVATE KEY"])
def test_remove_the_entire_private_key_or_an_interrupted_copy(label):
    start = f"-----BEGIN {label}-----\nsynthetic_body\nsecond_line"
    assert redact_text(start) == "[REDACTED]"
    block = start + f"\n-----END {label}-----"
    assert redact_text(f"before {block} after {block}") == "before [REDACTED] after [REDACTED]"


def test_redact_an_entire_key_even_when_the_prefix_has_a_separator():
    for item in ["sk-abc123defghijklmnop", "sk-project-placeholder_0123456789-example"]:
        assert redact_text(item) == "[REDACTED]"


def test_structured_reporting_redacts_each_string_without_damaging_the_record(monkeypatch):
    client = AMCClient()
    marker = "-----BEGIN RSA PRIVATE KEY-----\nsynthetic_body\n-----END RSA PRIVATE KEY-----"
    payload = {"note": [marker, {"key": "Bearer secretvalue9999"}], "count": 4, "safe": "example"}
    monkeypatch.setattr(client, "_call_bridge", lambda _path, report: report)
    for result in [
        client.report_output("example", payload),
        client.report_telemetry("example", "agent_stdout", payload),
        client.report_evidence("example", "note", payload),
    ]:
        serialized = json.dumps(result["payload"])
        assert "secretvalue" not in serialized
        assert "synthetic_body" not in serialized
        assert result["payload"]["note"][0] == "[REDACTED]"
        assert result["payload"]["count"] == 4
        assert result["payload"]["safe"] == "example"
    assert payload["note"][0] == marker


def test_ambiguous_field_names_fail_before_reporting():
    client = AMCClient()
    with pytest.raises(ValueError, match="merge fields"):
        client.report_evidence("group", "note", {"Bearer fictional_secret123": 1, "[REDACTED]": 2})


@pytest.mark.parametrize("method", ["evidence", "telemetry", "output"])
def test_secret_field_values_never_cross_the_reporting_transport(monkeypatch, method):
    from io import BytesIO
    from unittest.mock import Mock

    client = AMCClient(token="lease_for_testing", bridge_url="http://127.0.0.1:3212")
    response = BytesIO(b'{"received": true}')
    response.headers = {}
    response.code = 200
    opener = Mock()
    opener.open.return_value = response
    monkeypatch.setattr("urllib.request.build_opener", lambda *_: opener)
    values = {"api_key": "opaque", "Password": 4054, "clientSecret": {"nested": "opaque"},
              "token": ["opaque"], "private-key": "opaque", "authorization": "opaque",
              "x-api-key": "opaque", "db.password": "opaque", "refreshToken": "opaque",
              "cookie": "opaque", "ＯＰＥＮＡＩ＿ＡＰＩ＿ＫＥＹ": "opaque"}
    names = Path(__file__).with_name("credential-fields.json")
    for field in json.loads(names.read_text(encoding="utf-8")):
        values[field] = "opaque"
    payload = {"values": values, "count": 9, "prompt_tokens": 315, "nextPageToken": "cursor9",
               "detail": "Bearer abcdefghijk+opaque/part~tail==", "api_key_name": "slot"}
    if method == "evidence":
        client.report_evidence("example", "note", payload)
    elif method == "output":
        client.report_output("example", payload)
    else:
        client.report_telemetry("example", "agent_stdout", payload)
    wire = opener.open.call_args.args[0].data
    assert b"opaque" not in wire and b"4054" not in wire and b"~tail" not in wire
    stored = json.loads(wire)["payload"]
    assert stored["count"] == 9 and stored["api_key_name"] == "slot" and stored["nextPageToken"] == "cursor9"
    assert stored["prompt_tokens"] == 315
    assert set(stored["values"].values()) == {"[REDACTED]"}
    assert stored["detail"] == "[REDACTED]"
    assert payload["values"]["api_key"] == "opaque"


@pytest.mark.parametrize("field", ["correlation_id", "run_id", "provider", "event_type", "session_id"])
def test_metadata_cannot_carry_a_credential(monkeypatch, field):
    client = AMCClient()
    monkeypatch.setattr(client, "_call_bridge", lambda *_: pytest.fail("metadata left the client"))
    event = {"session_id": "example", "event_type": "agent_stdout", "payload": {}}
    event[field] = "Bearer abcdefghijk+part/tail=="
    with pytest.raises(ValueError, match="identifier"):
        client.report_telemetry(**event)
    if field in ("session_id", "event_type"):
        with pytest.raises(ValueError, match="identifier"):
            client.report_evidence(**event)


@pytest.mark.parametrize("key", [1, None, True, 1.5])
def test_only_unambiguous_json_field_names_are_allowed(monkeypatch, key):
    client = AMCClient()
    monkeypatch.setattr(client, "_call_bridge", lambda *_: pytest.fail("ambiguous fields left the client"))
    with pytest.raises(ValueError, match="string"):
        client.report_evidence("example", "note", {"items": [{"1": "a", key: "b"}]})


def test_usage_is_not_a_credential_and_session_ids_do_not_merge(monkeypatch):
    client = AMCClient(token="lease_for_testing")
    monkeypatch.setattr(client, "_call_bridge", lambda _path, report: report)
    usage = {"input_tokens": 3, "output_tokens": 6, "total_tokens": 9, "tokens": 9}
    assert client.report_evidence("id", "usage", usage)["payload"] == usage
    assert client.report_evidence("id", "note", {"body": "prefix lease_for_testing suffix"})["payload"] == {
        "body": "prefix [REDACTED] suffix"
    }
    with pytest.raises(ValueError, match="identifier"):
        client.report_evidence("id-lease_for_testing", "note", {})


def test_short_opaque_lease_does_not_overwrite_unrelated_fields(monkeypatch):
    client = AMCClient(token="t")
    monkeypatch.setattr(client, "_call_bridge", lambda _path, report: report)
    note = client.report_evidence("test", "measurement", {"count": 71, "text": "normal"})
    assert note["payload"] == {"count": 71, "text": "normal"}
