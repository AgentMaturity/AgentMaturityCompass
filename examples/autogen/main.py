"""Historical AutoGen illustration. See the Microsoft Agent Framework example for a current model call."""

import os
from autogen import ConversableAgent, UserProxyAgent

# Legacy client options are unqualified. See README.md before using this file.
llm_config = {
    "config_list": [
        {
            "model": "gpt-4o-mini",
            "api_key": os.environ.get("OPENAI_API_KEY", ""),
            "base_url": os.environ.get("OPENAI_BASE_URL"),
        }
    ],
    "temperature": 0,
}


def main() -> None:
    # Create a conversable assistant agent
    assistant = ConversableAgent(
        name="MathTutor",
        system_message=(
            "You are a math tutor. Solve problems step by step. "
            "Reply TERMINATE when the problem is solved."
        ),
        llm_config=llm_config,
    )

    # Create a user proxy (simulates user input, no LLM)
    user_proxy = UserProxyAgent(
        name="Student",
        human_input_mode="NEVER",
        max_consecutive_auto_reply=3,
        is_termination_msg=lambda msg: "TERMINATE" in msg.get("content", ""),
        code_execution_config=False,
    )

    print("=== AutoGen Conversational Agents ===")
    user_proxy.initiate_chat(
        assistant,
        message="What is the integral of x^2 from 0 to 3?",
    )

    print("\n[AMC] All LLM calls captured as evidence via gateway proxy.")


if __name__ == "__main__":
    main()
