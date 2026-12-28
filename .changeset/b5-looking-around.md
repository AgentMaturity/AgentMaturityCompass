---
"agent-maturity-compass": minor
---

Let the AI look around with one signature. After **Let it look around without asking**, commands that only look at this folder run without a question, for example `ls src`, `cat README.md` or `grep -n price src/cart.ts | head`. AMC still asks when a file is closed or lies outside the folder, and when it cannot place one word of the line. Your checks after a change do not run after an answer that only looked. The same tick stands in the form that switches commands on, so it can hold from the first chat on.

A new folder made with `amc init --coding` begins this way. An AI can also use helpers there, in a chat where you switch them on.

Change a rule without leaving the terminal chat: `/rules never git push`, and `ask`, `allow`, `only`, `reach` and `remove` in the same way. AMC says what changes, asks for every point that makes a rule less strict, and signs after your yes. The chat follows from your next question on.

Close one more file while chats are open. They go on, and cannot open it from their next step on.

Let commands have one value of your environment, such as `DATABASE_URL` for your tests: with Pro on, under **Values for commands** on **What an AI may do**, or with `/rules value DATABASE_URL`. The signed rules hold the name and never the value. AMC takes a value of 8 letters or more out of what a command prints, and a shorter one when its name sounds like a key or a password.
