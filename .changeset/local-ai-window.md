---
"agent-maturity-compass": minor
---

AMC knows how much of a chat an AI on this computer holds. It tells Ollama with each request how many tokens to hold (`num_ctx`), so a longer chat keeps its beginning, and it shortens the chat before that number is full. LM Studio and llama.cpp say for how many tokens they loaded a model; when that is too little for a chat, `amc chat` says so at the start and names the way to more. A number that you typed (`ai.memory-size`) wins. A chat of OpenRouter, Gemini or an AI on this computer also goes on with `amc chat --continue` when AMC learned the size of its AI after the chat had begun. When AMC makes the older part of a chat shorter by itself, or cannot because your own messages stay word for word, the terminal says so in one plain sentence with the command that helps.
