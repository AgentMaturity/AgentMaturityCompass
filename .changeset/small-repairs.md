---
"agent-maturity-compass": minor
---

**Mark all new answers as read with one press, and see the size of every part of a chat with `/compact parts`.**

- "Mark all as read" stands beside the number of new answers above the list of chats.
- The page Agents says what an agent still needs and which step settles it. "Verified control" is named only where Claude Code or Pi is connected.
- The pages of an agent plan say what a person who works alone may decide, and when somebody else has to.
- The number beside Approvals counts again right after you decide about a plan.
- The message field names the limit of pictures that was met, and a PDF counts in the size of a message too. Profile stands at once.
- When an answer ended badly, its card stays until the chat goes on, and what did not end cleanly stands under it.
- In the terminal chat, `/compact parts` lists every part of the chat in plain lines with its size, `/context` tells AMC's own notes to the AI apart from your messages, and `/rename ""` brings back the first words of the chat.
- `amc rules` asks for the last less strict point and for the signature in one question.
- A refused scorecard, export or alert test names what is locked or missing and the command that helps.

**For scripts that read what AMC prints:**

- `amc status` and `amc usage` speak in sentences: "Ready for work: yes" stands where "Readiness: READY" stood. For a script, `/readyz` of a running AMC and `amc usage --json` stay as they were.
- `/compact parts` in the terminal chat prints lines and no JSON. `amc session compact --json` stays as it was.
- `amc alerts test` ends with exit code 1, and its route answers 500, when `.amc/alerts.yaml` and its signature are both missing in a folder that had signed rules for alerts before. It was 3 and 409.
- In agent mode, `amc residency-policy --region` and `amc tenant-register` belong to the owner. `amc residency-policy --list` still reads.
- In `amc fleet status --inventory` and its route, `missing_from_fleet_minimum` names "verified control" only for an agent where Claude Code or Pi is connected.
- A chat in the API has a new optional field `cleanup`: what did not end cleanly when the program behind it was stopped, each in a sentence. `error` stays as it was.
