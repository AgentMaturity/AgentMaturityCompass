"""Microsoft Agent Framework on the AMC chat completions route."""

import asyncio

from agent_framework.openai import OpenAIChatCompletionClient
from amc_gateway import PROMPT, async_client, show_reply


async def main():
    model, client = async_client()
    async with client:
        route = OpenAIChatCompletionClient(model=model, async_client=client)
        result = await route.as_agent(name="Desk").run(PROMPT)
        show_reply(result.text)


if __name__ == "__main__":
    asyncio.run(main())
