---
"agent-maturity-compass": minor
---

You can go back in the terminal chat as you like. `/rewind 3` offers `files`, `both` or `chat`. With `chat`, only the chat goes back, in a copy that ends before answer 3, and every file stays as it is now. `/rewind 3 notes.txt` puts back one file, and `/fork 3` goes on in a copy that ends after answer 3. The first chat stays as it is, and `/fork cancel` goes back to it. The signed record says that you asked for it and that the files stayed.

`amc chat` shows a summary of what Claude and Gemini thought, as the page does. Ctrl+T shows it while the AI works, and `/show thinking` shows it afterwards. Your setting "Ask for a summary of the thinking" counts in the terminal too, and `--thinking-summary usual|always|never` says it for one start. `amc ask` takes `--set chat.summary=always`.
