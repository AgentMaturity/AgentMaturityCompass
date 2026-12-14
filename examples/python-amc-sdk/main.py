"""One chat request using only the Python standard library and the AMC adapter."""

import http.client
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from local_adapter import PROMPT, local_route, show_reply


def main():
    base, model, lease, headers = local_route()
    url = urlsplit(base)
    connection = http.client.HTTPConnection(url.hostname, url.port, timeout=30)
    try:
        body = json.dumps({
            "model": model,
            "messages": [{"role": "user", "content": PROMPT + " Reply with just the box name."}],
            **({"max_tokens": 32} if url.path == "/local" else {"max_completion_tokens": 32}),
        })
        connection.request("POST", url.path + "/v1/chat/completions", body, {
            **headers, "Content-Type": "application/json", "Authorization": "Bearer " + lease,
        })
        response = connection.getresponse()
        if response.status != 200:
            raise SystemExit(f"Model request failed with HTTP {response.status}. Check your gateway.")
        reply = json.loads(response.read(1024 * 1024))
        show_reply(reply["choices"][0]["message"]["content"])
    finally:
        connection.close()


if __name__ == "__main__":
    main()
