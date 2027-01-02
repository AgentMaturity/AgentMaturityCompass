"""Use the short-lived AMC adapter lease for the local OpenAI-compatible route."""

import httpx
from openai import AsyncOpenAI

from local_adapter import PROMPT as PROMPT, local_route, show_reply as show_reply


def gateway():
    base, model, lease, headers = local_route()
    return model, {
        "base_url": base + "/v1",
        "api_key": lease,
        "default_headers": headers,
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
        model=model, **settings, use_responses_api=False, streaming=False, max_tokens=96,
        http_client=httpx.Client(follow_redirects=False, trust_env=False),
        http_async_client=httpx.AsyncClient(follow_redirects=False, trust_env=False),
    )
