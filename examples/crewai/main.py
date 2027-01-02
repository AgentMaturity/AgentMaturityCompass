"""A CrewAI agent that checks a fictional register with no tools or delegation."""

import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from local_adapter import PROMPT, local_route, show_reply


def main():
    base, model, lease, headers = local_route()
    os.environ["CREWAI_DISABLE_TELEMETRY"] = "true"
    os.environ["OTEL_SDK_DISABLED"] = "true"
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    from crewai import LLM, Agent, Crew, Task

    client = LLM(
        model="openai/" + model, base_url=base + "/v1", api_key=lease,
        default_headers=headers, stream=False, max_retries=0, timeout=30,
    )
    reviewer = Agent(
        role="Equipment desk",
        goal="Flag missing dates without inventing values.",
        backstory="You review a fictional register.",
        llm=client, tools=[], allow_delegation=False, max_iter=2, max_retry_limit=0,
    )
    task = Task(description=PROMPT, expected_output="One box name", agent=reviewer)
    result = Crew(agents=[reviewer], tasks=[task], memory=False, verbose=False).kickoff()
    show_reply(result.raw)


if __name__ == "__main__":
    main()
