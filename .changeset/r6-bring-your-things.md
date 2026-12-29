---
"agent-maturity-compass": minor
---

Run `amc bring` to review what you can use from Claude Code, Codex and pi. AMC looks in the project and your home folder. You choose what to bring over, and the original files stay in place.

- Review skills, commands and helpers together with one password. Use `amc skills review` to read all pending skills, or `amc bring helpers` for your Claude Code helpers.
- With `amc mcp bring`, choose tool programs from `.mcp.json`. Review the programs before starting them and decide separately whether to allow their tools. AMC records each decision.
- **Take over hooks** keeps each project’s hooks in that project. Hooks from your home folder apply across projects.
- Check instructions, settings, rules and old chats before bringing them over. AMC asks for keys when it needs to sign a change.

Type `/trust` in a chat or `amc trust workspace` in the terminal to review what trusting a folder allows. After you agree, the AI gets the folder’s instructions with your next question.

An owner working alone in an ordinary folder can sign **My own yes is enough** for a tool program. Regulated and shared folders keep both approvals.

freeze-exception: SH-UI - `amc bring` lets you review and import items from Claude Code, Codex and pi.
