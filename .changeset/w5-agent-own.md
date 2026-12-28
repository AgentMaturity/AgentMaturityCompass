---
"agent-maturity-compass": minor
---

You can make an agent and use it on your own. With a low or medium risk nobody else is needed until the end of Setup. There the page says **Your agent is set up**, and **Talk to it** opens a chat with it. The page also says what comes after that, and **Invite someone** stands beside it. Home, Agents, the chat menu and the plan beside a chat say the same.

An agent knows its own rules from its first chat on. The AI is told its job, what it may read, what it must never do and when an answer is good, in the words of the plan. The AI run of Setup is told the same, and so is a chat in the terminal with `amc chat` or `amc ask`. The words stand in one signed file. When AMC cannot read that file, the chat says that it works without the rules. The part **Rules** of the plan writes the file anew. A job may hold words in double brackets, for example a form letter. To change them, open **Job** in the plan and press **Change my answers**, also when the agent stands at a later part already.

Setup goes on by itself when its AI run ends. The first page of a new agent names the AI that you use already. The answers beside the questions stay inside their folder.

`amc agent add` asks three things: what the agent does, its name and its AI. The vault passphrase comes before the first question. AMC fills in the rest, and `--details` asks for all of it. With `--name`, `--job` and `--ai` a script needs no terminal; `--id` and `--address` are there too.
