"""One OpenHands SDK model request with no local file or shell tools."""

import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from local_adapter import PROMPT, local_route, show_reply


def main():
    base, model, lease, headers = local_route()
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    os.environ["OTEL_SDK_DISABLED"] = "true"
    from openhands.sdk import LLM
    from openhands.sdk.llm import Message, TextContent

    llm = LLM(
        model="openai/" + model, api_key=lease, base_url=base + "/v1",
        num_retries=0, timeout=30, stream=False,
    )
    answer = llm.completion(
        messages=[Message(role="user", content=[TextContent(text=PROMPT)])],
        extra_headers=headers,
    )
    text = "".join(part.text for part in answer.message.content if isinstance(part, TextContent))
    show_reply(text)


if __name__ == "__main__":
    main()
