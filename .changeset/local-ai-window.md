---
"agent-maturity-compass": minor
---

When choosing an AI on this computer, you can see how much of a chat it can hold. Use `ai.memory-size` to set a limit, even when automatic shortening is off.

AMC checks the model’s size at the local address you chose for Ollama. When the size is known, AMC sends the limit as `num_ctx`. AMC asks Ollama to refuse an overfull chat with `truncate: false`. A server that ignores this setting may drop the beginning.

If LM Studio or llama.cpp allows too little room, `amc chat` shows how to increase it. You can continue an OpenRouter, Gemini or local chat even if AMC learned its size after it began.
