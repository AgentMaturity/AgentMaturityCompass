"""Run a two-node LangGraph over the local AMC gateway."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
from typing import Annotated, TypedDict

from amc_gateway import langchain_chat, show_reply
from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage
from langgraph.graph import StateGraph, START, END
from langgraph.graph.message import add_messages


class AgentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    step_count: int


def main() -> None:
    llm = langchain_chat()

    # Define graph nodes
    def planner(state: AgentState) -> AgentState:
        """Plan the approach to answer the question."""
        messages = [
            SystemMessage(content="You are a planner. Break the question into steps."),
            *state["messages"],
        ]
        response = llm.invoke(messages)
        return {
            "messages": [response],
            "step_count": state.get("step_count", 0) + 1,
        }

    def executor(state: AgentState) -> AgentState:
        """Execute the plan and provide a final answer."""
        messages = [
            SystemMessage(content="You are an executor. Given the plan above, provide a concise final answer."),
            *state["messages"],
        ]
        response = llm.invoke(messages)
        return {
            "messages": [response],
            "step_count": state.get("step_count", 0) + 1,
        }

    def should_continue(state: AgentState) -> str:
        """Route to executor after planning."""
        if state.get("step_count", 0) >= 2:
            return "end"
        return "execute"

    # Build the graph
    graph = StateGraph(AgentState)
    graph.add_node("planner", planner)
    graph.add_node("executor", executor)

    graph.add_edge(START, "planner")
    graph.add_conditional_edges("planner", should_continue, {
        "execute": "executor",
        "end": END,
    })
    graph.add_edge("executor", END)

    app = graph.compile()

    # Run the graph
    print("=== LangGraph Stateful Agent ===")
    initial_state: AgentState = {
        "messages": [HumanMessage(content="Explain why the sky is blue in two sentences.")],
        "step_count": 0,
    }

    result = app.invoke(initial_state)
    final_message = result["messages"][-1]
    print(f"Steps taken: {result['step_count']}")
    show_reply(final_message.content)


if __name__ == "__main__":
    main()
