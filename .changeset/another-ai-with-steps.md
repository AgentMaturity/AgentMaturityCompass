---
"agent-maturity-compass": minor
---

Another AI can go on with a chat that worked in a folder.

- **On the page and in the terminal.** Choose another AI in a chat that used tools or files. The new AI gets the chat with all its steps, and the old record stays as it is. AMC asks first when the chat never left this computer until now.
- **Some AIs only take words.** Gemini’s steps stay in their original chat. An Ollama model can continue its own steps but cannot take over another AI’s steps. AMC says so before anything changes. The new AI then gets the words, with the text of files that you attached. The old chat keeps its steps and pictures and stays in your list.
- **Other settings.** The thinking, the limits and the style of a folder chat can change in the middle. AMC goes on in a signed copy that names the chat before it.
- **After a failure.** When an AI was busy in the middle of its work, **Try again** and your next message go on in the same chat. You can also hand the question to another AI, with the steps that were already done.
- **From an earlier answer.** **Start a new chat from here** also works in a chat with a folder or pictures. The new chat gets the words up to that answer, with the text of attached files.
- **For scripts.** `amc agent-loop run --fork-from SESSION_ID --fork-words --leave-steps` copies the words of such a chat.
