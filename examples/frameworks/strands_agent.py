"""Strands with an explicit OpenAI-compatible endpoint and no tools."""

import asyncio

from amc_gateway import PROMPT, async_client, show_reply
from strands import Agent
from strands.models.openai import OpenAIModel


async def main():
    model, client = async_client()
    async with client:
        route = OpenAIModel(client=client, model_id=model, stream=False)
        result = await Agent(model=route, callback_handler=None).invoke_async(PROMPT)
        show_reply(str(result))


if __name__ == "__main__":
    asyncio.run(main())
