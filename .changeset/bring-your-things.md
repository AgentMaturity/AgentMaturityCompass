---
"agent-maturity-compass": minor
---

Bring your things over from Claude Code and Codex. New routes under `/api/v1/bring` show the signed-in owner what these programs left on this computer (personal instructions, skills, commands, tool programs and notes), show exactly what a copy would bring, make the copy, and take it back. What was brought waits: a skill or command until a person accepts it, a tool program until it is reviewed, and instructions and notes come as single lines to choose from. Sign-ins, hooks, what the other program starts by itself, allow rules and old chats never come along. AMC leaves out what it recognizes as a key; a tool program stays behind when a key may stand in its start command or address. AMC only reads the files of the other program and starts nothing. The tool programs of Codex stay behind for now, because AMC cannot read its `config.toml`. `POST /api/v1/bring/pasted` cuts the pasted answer of another assistant into single lines, without an AI. `docs/NATIVE_SKILLS.md` describes all of it.

`amc mcp config` names the settings file and key that VS Code reads (`.vscode/mcp.json`, `servers`), and the place that Windsurf's documents name now.
