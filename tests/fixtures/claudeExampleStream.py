"""Check the real sample with an SDK stream that has work left after its result."""

import asyncio
import io
import os
import runpy
import sys
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "frameworks"
sys.path.insert(0, str(EXAMPLE))
BASE = "http://127.0.0.1:1/anthropic"
ENV = {
    "AMC_EVALUATED_AGENT": "1",
    "AMC_REQUESTED_MODE": "EXECUTE",
    "AMC_GATEWAY_URL": BASE,
    "ANTHROPIC_BASE_URL": BASE,
    "AMC_LEASE": "test-only",
    "ANTHROPIC_API_KEY": "test-only",
    "AMC_AGENT_ID": "example",
    "AMC_MODEL": "fixture",
}


class ResultMessage:
    is_error = False
    result = "Box B"


def check(fails_late):
    finished = []
    output = io.StringIO()

    async def query(*, prompt, options):
        assert prompt and not options.tools
        yield ResultMessage()
        await asyncio.sleep(0)
        assert Path(options.cwd).is_dir(), "The SDK needs its workspace until the stream closes."
        assert not output.getvalue(), "Do not print a result before the SDK finishes."
        finished.append(True)
        if fails_late:
            raise RuntimeError("late failure")

    module = SimpleNamespace(ClaudeAgentOptions=SimpleNamespace, query=query, ResultMessage=ResultMessage)
    with patch.dict(os.environ, ENV, clear=True), patch.dict(sys.modules, {"claude_agent_sdk": module}):
        with redirect_stdout(output):
            try:
                runpy.run_path(str(EXAMPLE / "claude_agent.py"), run_name="__main__")
            except RuntimeError as error:
                assert fails_late and str(error) == "late failure", error
            else:
                assert not fails_late
    assert finished, "The example abandoned the SDK stream at its first result."
    if fails_late:
        assert not output.getvalue()
    else:
        assert output.getvalue().splitlines()[0] == "Box B"


check(False)
check(True)
