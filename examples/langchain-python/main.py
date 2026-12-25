"""Run a prompt chain and then a small LangChain agent with one arithmetic tool."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from amc_gateway import langchain_chat, show_reply
from langchain.agents import create_agent
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.tools import tool


@tool
def multiply(left: int, right: int) -> str:
    """Multiply two small integers."""
    if abs(left) > 1_000_000 or abs(right) > 1_000_000:
        return "Choose smaller inputs."
    return str(left * right)


def main() -> None:
    llm = langchain_chat()
    prompt = ChatPromptTemplate.from_messages([
        ("system", "Give a short answer."),
        ("human", "{input}"),
    ])
    chain = prompt | llm | StrOutputParser()
    print(chain.invoke({"input": "What is 42 times 17?"}))
    agent = create_agent(llm, tools=[multiply])
    result = agent.invoke(
        {"messages": [{"role": "user", "content": "Use the calculator for 123 times 456."}]},
        {"recursion_limit": 5},
    )
    show_reply(result["messages"][-1].content)


if __name__ == "__main__":
    main()
