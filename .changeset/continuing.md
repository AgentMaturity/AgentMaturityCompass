---
"agent-maturity-compass": minor
---

When you choose a folder above, file names still start in the folder where you typed them.
Without file names, `amc review` checks the folder where you typed it.
If you press Ctrl+C at the folder question, `ask`, `review` and `pass` tell your script they stopped.
You can leave a Git project in a copy and bring the other files back.

AMC asks Ollama at the address you give it how much the model holds.
In a long local chat, the AI can leave out earlier answers and try once more.
Your words stay, and you can still read every answer on screen and in the record.
The page and the terminal say how many earlier answers the AI left out.
Open “What the AI remembers” to see how many answers were missing when it wrote the short form.
Programs can read the count for each message in `memory.answersLeftOut`.
`/compact` uses the memory size of the open chat.

When two people must agree, you can type yes or no.
You can try a sign-in file again or type `/exit`.
Another model can continue a browser chat from its words.
The command shown when you leave starts that copy later.
When you continue with another AI, the copy keeps the stops, steps and command limits of your chat.
If your usual stop is stricter, it counts too. You can check the limits with `/status`.
