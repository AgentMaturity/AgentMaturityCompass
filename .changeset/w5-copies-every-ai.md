---
"agent-maturity-compass": minor
---

A chat goes on after your signature, with every AI. Sign for commands or a web page that the AI asked for, and the chat goes on by itself with everything that was said and done. This counts for an AI in Ollama as well: its steps go along with their results.

A copy of a chat takes your pictures along, for the AI that answered after them. So does every other way that goes on in a copy: **New chat from here**, **Go on here**, **Go on under the new rules**, a changed setting, and `/fork` and `/rewind` in the terminal.

Some things cannot go along, for example the steps of Gemini, or your pictures when another AI goes on. The same holds when AMC stopped in the middle of the last answer. The chat then goes on with its words. A line at the beginning of the new chat says so for good, and **Open the old chat** stands beside it.

**Go on in a new chat** stands under a finished chat, also when the AI worked with files, commands or pictures. The card that says that AMC stopped before the answer was complete offers it too, once the chat has more than one question.

For programs: `whole: true` in `POST /api/v1/native-tasks/:taskId/fork` starts a chat with the words when AMC cannot copy the steps for the AI that goes on. The signed record of a copy names the model that took each step of Ollama, and says which picture belongs to which question. A chat that got only the words has the new field `stepsStayed`. `docs/CHATS.md` lists what goes along.
