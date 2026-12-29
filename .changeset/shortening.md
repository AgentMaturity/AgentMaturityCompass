---
"agent-maturity-compass": minor
---

When a chat fills up, AMC can leave out older answers and try a local AI once more. AMC leaves out the short form last. Your words stay, and the screen and the record keep every answer.

The page and terminal show how many answers the AI no longer sees. **What the AI remembers** shows how many were missing when the AI wrote the short form. In the terminal, `/compact` uses the open chat’s memory size.

Programs can read each message’s count in `memory.answersLeftOut`. A row with `shortForm: true` means AMC left out a short form.
