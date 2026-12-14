"""One Claude Agent SDK turn through AMC's local Anthropic API route."""

import asyncio
import os
import tempfile

from local_adapter import PROMPT, local_route, show_reply


async def main():
    base, model, lease, headers = local_route("/anthropic")
    # This standalone example uses a disposable CLI profile. The user's
    # Claude account and any cloud routing settings stay out of the run.
    for name in tuple(os.environ):
        if name.startswith(("CLAUDE", "ANTHROPIC_", "AWS_", "GOOGLE_", "AZURE_")):
            del os.environ[name]
    from claude_agent_sdk import ClaudeAgentOptions, ResultMessage, query

    with tempfile.TemporaryDirectory(prefix="amc-claude-example-") as scratch:
        options = ClaudeAgentOptions(
            model=model,
            tools=[],
            permission_mode="dontAsk",
            max_turns=1,
            strict_mcp_config=True,
            mcp_servers={},
            setting_sources=[],
            cwd=scratch,
            system_prompt="Answer a fictional equipment desk question in one line. Use only the supplied log.",
            extra_args={"bare": None, "no-session-persistence": None},
            env={
                "ANTHROPIC_API_KEY": lease,
                "ANTHROPIC_BASE_URL": base,
                "ANTHROPIC_CUSTOM_HEADERS": "x-amc-agent-id: " + headers["x-amc-agent-id"],
                "CLAUDE_CONFIG_DIR": scratch,
                "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                "NO_PROXY": "localhost,127.0.0.1,::1",
            },
        )
        # The SDK closes its transport and session files after yielding the result.
        # Exhaust the stream before reporting success or releasing this profile.
        result = None
        async for message in query(prompt=PROMPT, options=options):
            if isinstance(message, ResultMessage):
                result = message
        if result is None:
            raise RuntimeError("Claude stopped before returning a reply.")
        if result.is_error:
            raise RuntimeError("Claude did not finish. Check the gateway and model settings.")
    show_reply(result.result)

if __name__ == "__main__":
    asyncio.run(main())
