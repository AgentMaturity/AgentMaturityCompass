---
"agent-maturity-compass": minor
---

One reasoning effort scale (HP-10). `--effort off|low|medium|high|max` on `agent-loop run` and chat becomes each provider's own setting of the same name (DeepSeek, Anthropic, Gemini, Ollama). A level a provider lacks is refused before any request, naming the levels it has, and is never moved to a nearby level; OpenAI and compatible routes stay refused because AMC does not decode their reasoning output yet, and Anthropic thinking stays tools-free because thinking blocks are not yet recorded with their signature.
