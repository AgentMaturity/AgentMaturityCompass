---
"agent-maturity-compass": patch
---

The agent's shell now runs git and pagers non-interactively: output is printed instead of paged, `git commit` without `-m` fails at once instead of opening an editor, and git no longer waits on a credential prompt. Pass the message with `-m`.
