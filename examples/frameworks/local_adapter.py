"""Read a short-lived adapter credential without looking for a provider key."""

import os
import re


def local_route(prefix="/openai"):
    """The recipes support this workspace's local AMC adapter only."""
    required = {
        "/local": ("OPENAI_BASE_URL", "OPENAI_API_KEY"),
        "/openai": ("OPENAI_BASE_URL", "OPENAI_API_KEY"),
        "/anthropic": ("ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY"),
        "/gemini": ("GEMINI_BASE_URL", "GEMINI_API_KEY"),
    }
    base = os.environ.get("AMC_GATEWAY_URL", "")
    if prefix == "/openai" and base.endswith("/local"):
        prefix = "/local"
    base_name, key_name = required[prefix]
    address = re.fullmatch(r"http://(127\.0\.0\.1|\[::1\]):([0-9]{1,5})" + re.escape(prefix), base)
    lease = os.environ.get("AMC_LEASE")
    agent = os.environ.get("AMC_AGENT_ID")
    model = os.environ.get("AMC_MODEL")
    if (
        os.environ.get("AMC_EVALUATED_AGENT") != "1"
        or os.environ.get("AMC_REQUESTED_MODE") != "EXECUTE"
        or not lease or not agent or not model
        or not address or not 0 < int(address[2]) <= 65535
        or os.environ.get(base_name) != base or os.environ.get(key_name) != lease
    ):
        raise SystemExit(f"Start this example with amc adapters run and a signed local {prefix} route.")
    return base, model, lease, {"x-amc-agent-id": agent}


PROMPT = "A fictional equipment log gives box A a date. Box B has none. Which box needs a date?"


def show_reply(text):
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError("The model returned no text.")
    print(text)
    print("Open AMC Records to check which requests reached the gateway.")
