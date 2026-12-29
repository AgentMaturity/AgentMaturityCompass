---
"agent-maturity-compass": minor
---

Run `amc chat --continue` to reopen your newest chat. If another window has it open, choose a copy or the previous chat. A copy can start at the last finished answer while the AI writes the next one.

Use `--ai <company/model>` or `--model <name>` with `--continue` to go on with another AI in a copy. The original chat stays as it was. A copy keeps the tool choices, step limits, command limits and stops of the chat you continue. A stricter personal stop still applies. A limit in dollars does not count with an AI on this computer. For an AI without a known price, AMC sends nothing and names the command for a copy without the limits. Check the limits with `/status`.

You can continue a browser chat with a different model using the words of the chat. The terminal gives you a command to reopen that copy later. `/rewind` and `/fork` let you return to earlier answers.

For scripts, `amc agent-loop run --fork-from <id> --fork-finished` copies through the last finished answer.

freeze-exception: SH-UI - `amc agent-loop run --fork-finished` with `--fork-from` copies through the last finished answer.
