---
"agent-maturity-compass": minor
---

Text that comes from outside you and your signed settings is now fenced and checked before the agent reads it.

- The native agent reads `GEMINI.md` and `.cursorrules` as instruction files, with the same limits and folders as `AGENTS.md` and `CLAUDE.md`, ranked below `CLAUDE.md`.
- Workspace instruction files, skill text, MCP tool descriptions and MCP tool results reach the model between two lines AMC writes. Nothing inside can fake those lines: anything that reads as `[amc:`, look-alike characters included, is replaced by `(amc quoted)`.
- AMC scans instruction files, skills and MCP descriptions for hidden characters, hidden comments with instructions, phrases that tell the model to drop its rules or send data out, and descriptions that steer the model to other tools. A flagged file is still given to the model, marked as untrusted. A flagged skill is not offered to the model until a person loads it with `/name`. `amc mcp add` shows the scan's warnings before you say yes. Each finding is recorded once in the session's signed record (no text) and shown by `amc session show` and at the end of `amc agent-loop run`. The scan finds known tricks only; a clean scan does not mean the text is safe.
