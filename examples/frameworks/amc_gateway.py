"""Use the short-lived AMC adapter lease for the local OpenAI-compatible route."""

import os
from urllib.parse import urlsplit

import httpx
from openai import AsyncOpenAI


def gateway():
    base = os.environ.get("AMC_GATEWAY_URL", "")
    lease = os.environ.get("AMC_LEASE")
    agent = os.environ.get("AMC_AGENT_ID")
    model = os.environ.get("AMC_MODEL")
    url = urlsplit(base)
    if (
        os.environ.get("AMC_EVALUATED_AGENT") != "1"
        or not lease or not agent or not model
        or os.environ.get("OPENAI_API_KEY") != lease
        or os.environ.get("OPENAI_BASE_URL") != base
        or url.scheme != "http" or url.hostname not in ("127.0.0.1", "::1")
        or not url.port or url.path != "/openai"
        or url.username is not None or url.password is not None or url.query or url.fragment
    ):
        raise SystemExit("Start this example with amc adapters run and the local /openai route.")
    return model, {
        "base_url": base + "/v1",
        "api_key": lease,
        "default_headers": {"x-amc-agent-id": agent},
        "max_retries": 0,
        "timeout": 30,
    }


def async_client():
    model, settings = gateway()
    transport = httpx.AsyncClient(follow_redirects=False, trust_env=False)
    return model, AsyncOpenAI(**settings, http_client=transport)


def langchain_chat():
    from langchain_openai import ChatOpenAI

    model, settings = gateway()
    return ChatOpenAI(
        model=model, **settings, use_responses_api=False, streaming=False,
        http_client=httpx.Client(follow_redirects=False, trust_env=False),
        http_async_client=httpx.AsyncClient(follow_redirects=False, trust_env=False),
    )


PROMPT = "A fictional equipment log gives box A a date. Box B has none. Which box needs a date?"


def show_reply(text):
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError("The model returned no text.")
    print(text)
    print("Open AMC Records to check which requests reached the gateway.")
