---
"agent-maturity-compass": minor
---

A new folder lets a long task through. The daily numbers that AMC writes for each agent are larger: 5,000 questions to an AI, 100 million tokens, 1,000 small changes and 300 commands. What has to wait for a yes still waits. In a folder with the earlier, small numbers, **House rules** offers an owner **Use the larger numbers** while nobody has changed one, and `amc budgets init` writes them. That command now leaves numbers that somebody chose alone. House rules also has a choice for the tokens of a day.

One answer may take 64 steps instead of 8, on the page, in the terminal and in an editor, and up to 256 when you choose it. The number stands under **Steps for one answer** in the box of a chat and in the settings (`chat.steps`). It took the place of the field **Maximum steps**. A chat that began with 8 keeps 8. Work that a program starts without naming a number keeps 8 too. A chat can also grow twice as long before AMC cannot open it any more, and then AMC says so.

An answer in the browser may work for an hour instead of ten minutes. The program behind a chat runs for up to three hours, so the next message starts at once. In a workspace whose signed plan allows a shorter pass, both times are shorter, and AMC names the one that counted.

One message in the browser takes 256 KB of words instead of 16 KB, and 20 text files instead of 4. A long message folds in the page, so the answer stays in reach. When something is too large, AMC names its size and what fits, and in a chat with a folder it says that a file works better. For programs of your own, `amc acp --input-bytes` and `inputBytes` in the SDK give a line up to 12 MB of room.

A long answer no longer ends because the memory of the AI is full. When an answer has filled it, AMC asks the AI for a short form of the oldest finished steps of that same answer and goes on. Your own words stay word for word, the newest steps stay as they are, and every original stays in the record. Two short forms lie at least six steps apart. This needs an AI whose size AMC knows. `savedBytes` in a receipt for a dropped part can now be 0.

The page keeps the earlier answers of a long chat. It shows the newest 2,048 parts instead of 512, and **Show earlier answers** at the top brings the ones before. While an answer is written, the page asks only for what is new. A step in a folder with much recorded work takes less time, because AMC no longer calculates the fingerprint of an unchanged row twice. It still reads and checks every row each time.

A picture may have 5 MB instead of 640 KB, and twenty go into one message, 7 MB together. Every question sends all pictures of a chat again, so AMC takes the oldest out of the memory of the AI before the new ones go out. They stay in the chat and in the record. A chat with large pictures goes on after a break. Ollama gets pictures in a chat too. A picture without a report of the AI company counts as 4,784 tokens and not as its bytes. With a limit in dollars AMC says that the limit does not cover pictures.

A ring under the message box of a chat shows how full the memory of the AI is. Its box shows what fills it and the short form that AMC put in the place of an older part. For an AI that AMC does not know, such as one in Ollama, you can say in Settings how much it holds, and AMC then shortens its long chats in time. In Pro you choose whether AMC shortens early, late or never. `amc chat` follows the same settings. `--compact-threshold` works without `--context-window` when AMC knows the model.

"Shorten now" in a chat asks the AI for a short form, and you say what must stay. You read it first. With "Use it" it takes the place of the AI's earlier work in its memory, so the next answers need less of it. Your own words stay, and the chat and the record keep everything.

A PDF of up to 7 MB goes to Claude, Gemini and OpenAI Responses in a chat (the plus sign, then **A PDF**). The company reads it, and AMC sends it unchanged. A page can cost 1,500 to 3,000 tokens with each step, and the page says so before you send. The other AIs get no PDF from AMC, and the refusal names the ones of yours that do.

A chat can stop at a price that you choose ("Stop a chat at a price" in Settings), or in Pro at a number of tokens. AMC counts over the whole chat, stops after the step that passes the number, and signs the stop. One press goes on for the same amount again. When AMC cannot tell what a step cost, it stops and says so. `amc chat`, `amc acp` and the SDK take the same limits with `--stop` and `stop`. A session that is already past its limit in tokens opens no further turn. Before, it still sent one more request.

An answer that meets the number for one minute in House rules waits until the next request fits and goes on, instead of ending. The signed log holds each wait. The chat says once a day when 80 percent of a limit for the day is used, and once when a chat comes near its price ("Tell me before a limit" in Settings: 50, 80 or 95 percent, or never). An answer with more than eight steps says how many it took and how often AMC shortened the memory.

"My limit for a month" in Settings (`limit.month-usd`) holds the cost of a person's own chats in a workspace to a number of dollars. AMC adds up the signed records of the month, stops an answer at what is left, and sends no further message until the first day of the next month or a new number. An AI on this computer or in a plan goes on. For an AI without a known price the page asks once in each chat. Settings, `amc usage` and `amc chat` show what was used. A request that AMC's own limits held back no longer counts as one of unknown cost for a stop at a price.

Four numbers for Pro. "How long one answer may get" (`chat.max-tokens`) takes the place of the field "Maximum output tokens" and goes up to 64,000 tokens. "Stop when the AI repeats the same step" (`rules.repeats`) and "Stop after so many refusals" (`rules.refusals`) can only be stricter than AMC's own 5. "Late" for shortening a long chat now keeps the newest 6 steps word for word; `amc acp`, `amc agent-loop run` and `amc chat` have `--keep-recent-steps` for it.
