"""Source-only redaction fixtures. The examples are synthetic and never packaged."""

import json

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
