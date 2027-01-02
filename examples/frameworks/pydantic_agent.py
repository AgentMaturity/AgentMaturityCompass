"""A single Pydantic AI request through the AMC gateway."""

import asyncio

from amc_gateway import PROMPT, async_client, show_reply
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider
from pydantic_ai.usage import UsageLimits


async def main():
    model, client = async_client()
    async with client:
        route = OpenAIChatModel(model, provider=OpenAIProvider(openai_client=client))
        result = await Agent(route, retries=0).run(PROMPT, usage_limits=UsageLimits(request_limit=1))
        show_reply(result.output)


if __name__ == "__main__":
    asyncio.run(main())
