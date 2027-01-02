---
"agent-maturity-compass": minor
---

Run `amc chat --continue` to reopen your newest chat. A chat with an AI on this computer goes on at the address where it was begun. For an address elsewhere that you typed, use the command that AMC prints when you leave the chat. While the AI writes in another window, AMC offers a copy up to the last finished answer, or the chat before it. When nothing is written there, both windows go on with the same chat.

Use `--ai <company/model>` or `--model <name>` with `--continue` to go on with another AI in a copy. The original chat stays as it was. A copy keeps the tool choices, step limits, command limits and stops of the chat you continue. A stricter personal stop still applies. A limit in dollars does not count with an AI on this computer. For an AI without a known price, AMC sends nothing and names the command for a copy without the limits. Check the limits with `/status`.

You can continue a browser chat with a different model using the words of the chat. The terminal gives you a command to reopen that copy later. `/rewind` and `/fork` let you return to earlier answers.

For scripts, `amc agent-loop run --fork-from <id> --fork-finished` copies through the last finished answer.

freeze-exception: SH-UI - `amc agent-loop run --fork-finished` with `--fork-from` copies through the last finished answer.
