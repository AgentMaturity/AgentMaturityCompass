---
"agent-maturity-compass": minor
---

The newest Claude models take every level of "How hard the AI thinks", and there is a new level, "Very hard" (`--effort xhigh`). A Claude that comes out later takes them on its first day. AMC keeps what Anthropic's list of models says about levels and answer length, so the chat offers what a model really has.

An answer has more room when the AI thinks harder: up to 32,768 tokens from "Hard" on, and up to 64,000 at the highest level, as far as the model and the signed numbers of the folder allow. A length that you chose yourself ("How long one answer may get") counts first. A signed limit in dollars covers a Claude that thinks and works with tools. Stopping an answer of a thinking Claude or Gemini lets the next question through. An answer longer than one signed record can hold (64 KiB by default) keeps its beginning and ends as "reached its limit", so you can go on.

AMC gives the whole answer of a thinking AI from every company it knows: Mistral, Groq, Fireworks, Together, OpenRouter, and the programs vLLM, llama.cpp and LM Studio on your own computer. The thinking stands apart from the answer in the signed record and is not sent again. DeepSeek can think in a chat that uses no folder.

You can choose how hard GPT thinks with an OpenAI key, in the chat, as the usual choice and with `amc chat --effort`. A new chat with GPT 5.4 or later takes OpenAI's newer way by itself, so the newest GPT can use a folder and the web. An open chat stays as it is.

While you wait, the chat says for how long no word has come. When the service is busy or cannot be reached, it says so, counts down to the next try and names which try it is. A chat on the page waits as long as the service asks, up to a minute, as the terminal does.

You can choose how hard the AI thinks at Groq, Mistral, xAI, OpenRouter, Together and Fireworks, and in Ollama, vLLM and llama.cpp on your own computer. AMC offers what the model has. The first line of the choice names the level that the AI takes by itself, where its company says which, and the button beside the message shows the level that you chose.

AMC asks Claude and Gemini for a short summary of what they thought, and keeps it in the signed record. GPT writes one when you choose "Always" in "Ask for a summary of the thinking" (Pro, `chat.summary`). You read it above the answer under "What it was thinking". When OpenAI refuses because it has not checked your organisation, the chat says so and asks again without a summary at one press.

AMC waits longer for a silent AI: 5 minutes, and 15 for one that thinks hard or runs on your own computer. The terminal gave up after 60 seconds before. You can choose 5, 15 or 60 minutes with "How long AMC waits when an AI is silent" (Pro, `chat.patience`), or up to 60 minutes with `--patience`.

You can choose how often AMC asks again when a service is busy, from never to 10 times, and how long it waits at most before the next try (Pro, `chat.retries` and `chat.longest-pause`). Never means one question, also when the AI stays silent.

You can keep a level for each AI, for example "Hard" for Claude and "A little" for GPT. Choose the level in a chat and press "Always with GPT", or write the list `ai.effort` in the settings (Pro) or in the terminal. It counts before your usual level. In a terminal chat `/effort auto` lets the AI decide again, and `/model` leaves out a level that the next AI does not have.

An owner can set the highest level of thinking for everybody in a workspace ("Highest level of thinking", Pro, `amc settings set ai.highest-thinking medium`), and an organisation for a whole computer. The chat then offers only the levels up to it, and AMC checks every request again.

You can ask the same AI the last question again with more thinking (**More**, **Ask another AI**, **The same AI, thinking harder**). Both answers stand side by side with their levels, and you take one. The record of a chat shows how many tokens Claude used for thinking. The menu opens beside its button. "Which AI works best for me?" on Connections says how often you took the harder answer.

"Keep the beginning of a chat ready" (Pro, `chat.cache`) keeps it for an hour with Claude and for a day with GPT 4.1 and GPT 5 to 5.5, so a person who thinks for half an hour between two questions pays less.

"Faster, for more money" (Pro, `amc chat --fast`) lets one chat with Claude Opus 5.5 or most GPT models answer sooner, for two times the usual price or more. The record says at which speed each answer ran, and the estimated cost follows it. An owner can switch it off (`amc settings set ai.fast-way off`).

You can set the temperature, top-p, top-k and a seed for the AIs that use them ("Fine values", Pro, `chat.temperature` and three more, or `--temperature`, `--top-p`, `--top-k` and `--seed`). AMC shows only the fields that an AI uses, and sends none without your choice.
