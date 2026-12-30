---
"agent-maturity-compass": minor
---

The shell knows the names that people bring from Claude Code, Codex and pi. `amc "a question"` begins a chat, `amc -c` goes on with the newest one, `amc -r` shows your chats to choose from, and `amc -p` gives only the answer. The words `resume`, `exec`, `--print` and `config set` work behind `amc` too. `amc --model <name>` begins a chat with this AI, and `amc settings <name> <value>` changes a setting. For words such as `plugins`, `logout` or `cost`, AMC names its own command. `amc session open` without a name shows your chats, and words behind the name are the next message.

`/model ollama/llama3.2` in the terminal chat and `amc models first ollama/llama3.2` take the company and the AI in one word, as `--ai` does.
