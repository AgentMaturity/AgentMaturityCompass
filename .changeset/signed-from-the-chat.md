---
"agent-maturity-compass": patch
---

What an owner signs from a chat is bound to what the owner saw.

On the page, switching commands on for a folder asks for the owner's password every time, also where two people must approve. `POST /api/v1/policy/ai-rules` answers 403 without it. The terminal chat keeps its own confirmation.

A paper for a web site carries the site and the list that the owner read. If the list changed in between, or the rules about where data may go refuse the site, the answer is 409 and nothing is signed.

An instruction file above the folder is switched on only with the checksum of the text that the page showed, and AMC reads the file again when it saves the decision. A file with more than one hard link is not read.

At most 20 pictures go to an AI in one step.

`amc session check <chat>` judges the chosen chat, also while other chats of the folder are open, and names the chats that wait. `amc agent-loop verify` keeps its strict verdict over the whole record.

After a signed change of the rules, a step that a program or a background task asks for is checked against the new rules.

The terminal chat offers to open a web site only when the chat has the tool that reads web pages.
