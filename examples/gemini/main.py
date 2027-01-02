"""One Google GenAI SDK call to AMC's local Gemini route."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from local_adapter import PROMPT, local_route, show_reply


def main():
    base, model, lease, headers = local_route("/gemini")
    from google import genai
    from google.genai import types

    options = types.HttpOptions(
        base_url=base, api_version="v1beta", headers=headers, timeout=30_000,
        client_args={"trust_env": False, "follow_redirects": False},
        retry_options=types.HttpRetryOptions(attempts=1),
    )
    with genai.Client(vertexai=False, api_key=lease, http_options=options) as client:
        result = client.models.generate_content(model=model, contents=PROMPT)
        show_reply(result.text)


if __name__ == "__main__":
    main()
