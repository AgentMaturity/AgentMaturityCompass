---
"agent-maturity-compass": minor
---

An AI that works in a folder keeps a list of its steps, and you see it above the message box while it works: "3 of 7 done". Press it to see all steps. It is the AI's own list, and AMC has not checked it. New folders have this at once, and `amc init --coding` too. In an older folder an owner signs it at **Review working rules**. The list is kept also where the signed rules only simulate reads.

In a chat with a folder you choose the **Way of working** at the message box, for each message: **Ask as usual**, **Plan first, change nothing**, **Only read**, and with Pro **Ask before everything**, where the AI also asks before it reads a file. No way gives the AI more than the rules of the folder.

With **Plan first** the AI only reads, shows you a plan and stops. You press **Do it**, **Change it** or **No**. Nothing starts without your press, and each change still asks. You can also **Edit** the plan and say yes to your own words. Under **More** you write remarks on single lines, copy the plan, save it as a file, or take it to a new chat, where another AI may do it.

When an AI in a folder needs a decision, it asks you in the chat, with choices to press, a field for your own words and **You decide**. Your reply is the next message, today or tomorrow, and it is never a permission. **Settings, Chat, The AI may ask me questions** turns it off for new chats.

In `amc chat`, `/plan` with words after it sends them as a planned question. When the plan is ready, the terminal shows all of it and asks: 1 Do it, 2 Change it, 3 Keep it and do nothing.

Under **Settings, Chat** you choose how a new chat begins: with your folder, and with your usual way of working. `amc chat` takes **Plan first** and **Ask before everything** from there too.

If you do not know how to describe a task, press **Ask me first, then plan** under the message box of a new chat with a folder. The AI asks you one question at a time and then makes a plan. A message that you wrote before a plan or a question came waits until you press **Send it**.

With Pro you can give one chat fewer tools: **What may it use in this chat?**, **A folder**, **Choose the tools**. In the terminal: `amc chat --only-tools fs.read,ls,glob`, and the same for `amc agent-loop run`. The choice only takes tools away and holds for the whole chat.

A chat that waits for you says so in the list: "asks you something" or "has a plan for you". Home shows these chats first, and `/resume` in `amc chat` says the same.

Kept to the plan? Under finished work a chat says which changed files its plan had named, and which not. It compares names and does not judge the work. In the terminal `amc session plan` says the same for a chat, by its number or its name.

freeze-exception: SH-UI - `amc session plan` lets a person at the terminal compare the files that a chat changed with the files that its plan named.

Go on until the list is done. On the to-do list of a chat you can let AMC send "Go on with your list" by itself, up to 3, 5, 10 or 20 times. It stops when the list is done, when nothing gets done and when the AI needs you.

sdk-api: `AgentSessionInit` gains the optional fields `planMode` (`true` ends with a plan, `"read"` lets the AI only read and ends without one) and `questionsEndAnswer`: a question that the AI asks with choices ends the answer, and the choice of the person comes back as the next message.
