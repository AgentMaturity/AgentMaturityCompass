"""OpenAI Agents SDK with fictional local lookup tools and an explicit AMC client."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from agents import Agent, OpenAIChatCompletionsModel, RunConfig, Runner, function_tool
from amc_gateway import async_client, show_reply


@function_tool
def get_weather(city: str) -> str:
    """Get the current weather for a city."""
    # Simulated weather data for demo
    weather_data = {
        "london": "Cloudy, 12°C",
        "tokyo": "Sunny, 24°C",
        "new york": "Rainy, 8°C",
    }
    return weather_data.get(city.lower(), f"No data for {city}")


@function_tool
def get_population(city: str) -> str:
    """Get the population of a city."""
    pop_data = {
        "london": "8.8 million",
        "tokyo": "13.9 million",
        "new york": "8.3 million",
    }
    return pop_data.get(city.lower(), f"No data for {city}")


async def main() -> None:
    model, client = async_client()
    async with client:
        travel_agent = Agent(
            name="TravelAdvisor",
            instructions=(
                "Use the fictional lookup tools for a short travel comparison. "
                "Clearly label the information as fictional."
            ),
            tools=[get_weather, get_population],
            model=OpenAIChatCompletionsModel(model=model, openai_client=client),
        )
        result = await Runner.run(
            travel_agent,
            "Compare fictional trips to Tokyo and London.",
            run_config=RunConfig(tracing_disabled=True),
            max_turns=3,
        )
        print(f"Model responses: {len(result.raw_responses)}")
        show_reply(result.final_output)


if __name__ == "__main__":
    asyncio.run(main())
