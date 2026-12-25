# Chat with an AI

Ask a question in your browser or in a terminal. AMC writes down what you asked, which AI answered and what it answered, and signs that record.

## Ask your first question

1. Open a terminal in an empty folder and type `amc`. Your browser opens a chat. You need no account for this.
2. Write what you need and press **Enter**. **Shift+Enter** begins a new line.
3. AMC asks **Which AI should answer?** Choose an AI on this computer, your ChatGPT plan or a key. To look around first, choose **Look first, with made-up answers**. That costs nothing.
4. Read the line below the box. It says where your words go and whether an answer costs money.

An answer can be wrong. Check what matters.

## Make the answer better

| You want | Press |
| --- | --- |
| Fewer words, easier words, or steps to follow | **Shorter**, **Simpler** or **As steps** under the answer |
| Another try, another AI, another language | **More** under the answer |
| To use a file or a picture | **+** beside the box |
| Today's facts | **What it may use**, then **The web** |
| The AI to read and change files | **What it may use**, then **A folder**. See [Let an AI work in a folder](WORK_IN_A_FOLDER.md) |
| An agent that does this job again | **Make an agent from this chat** in the menu of the chat. The plan opens beside it. See [Build an agent](BUILD_AN_AGENT.md) |
| To talk to an agent you made | the menu of AIs beside the box, then **Your agents** |
| More thinking, shorter answers, or a stop at a price | **How the AI works in this chat** |

To stop an answer, press **Stop**.

## Ask AMC about your agent

Under the box of a new chat stands a row with AMC's own tools. In every other chat, press **AMC** in the message box, or type `/` and the name.

| Tool | It answers |
| --- | --- |
| **Score** | How far is this agent? |
| **Shield** | Does it hold when somebody tries to trick it? |
| **Enforce** | What may it do, and what does it ask first? |
| **Vault** | Where are the keys, and what stays closed? |
| **Watch** | What did it do? |
| **Comply** | Which rules of the law are answered? |
| **Fleet** | What are all my agents doing? |
| **Passport** | What can I show to somebody else? |
| **A4** | Can AMC build an agent for this job? |

The answer stands in a card beside the chat, with a few facts and the next step, and the chat goes on. Reading a card measures nothing. A green dot on a tool means that nothing waits, an amber square that something needs you, and an empty ring that nothing was measured or made yet.

**Ask the AI about this** adds the facts of the card to your next message as a text and writes a question that you can change. Nothing goes out before you send it.

Without an account you can read the cards. The next steps need one.

## Find and keep your chats

The list on the left holds your chats. The menu of a chat gives it another name, pins it to the top, saves it as a file, puts it away or deletes it. **New private chat** is for words that should not stay. [Your chats](CHATS.md) says what each choice keeps.

An answer that helped you can become a skill: press **Keep this as a skill** under it, and use it again in another chat.

## In a terminal

```sh
amc chat                      # a chat with questions and answers
amc chat --continue           # go on with your last chat
amc ask "What is a lease?"    # one answer, then it ends
amc sessions list             # your chats by name
```

In the chat, type `/help` for the commands and `/exit` to leave. `/model` changes the AI.

## You come from Claude Code, Codex or pi

Type the names you know. On the page, `/` in an empty message opens a list, and what you type after it finds the place. The terminal chat knows most of these names too.

| You type | On the page | In the terminal chat |
| --- | --- | --- |
| `/model` | Choose an AI for this chat | The same |
| `/permissions` | What an AI may do in every chat | The rules of this folder |
| `/mcp` | Your tool programs | The same |
| `/diff`, `/rewind` | What a chat changed, and the way back | The changed lines, or the files put back |
| `/compact` | Make this chat shorter | The same |
| `/clear` | A new chat. The old one is kept | The same |
| `/resume` | Find an earlier chat | Go on with an earlier chat |
| `/memory` | What this folder tells the AI | Keep a sentence for every chat |
| `/output-style` | How the AI works in this chat | How the AI answers |
| `/config`, `/theme` | Settings | It names the command for your shell |

In your shell, these mean the same as in the other programs:

| You type | What AMC does |
| --- | --- |
| `amc "What is in this folder?"` | Begins a chat with this question |
| `amc -c` | Goes on with the newest chat of this folder |
| `amc -r` or `amc resume` | Shows your chats, and you choose one. `amc -r <number or name>` opens it at once |
| `amc -p "…"` or `amc exec "…"` | Gives only the answer, for a script |
| `amc --model <name>` | Begins a chat with this AI |
| `amc config set <name> <value>` | Changes a setting. `amc settings <name> <value>` is the same |

[Bring what you have](CONNECT_AIS_AND_TOOLS.md#bring-what-you-have) copies skills, tools and settings from Claude Code or Codex. [Old chats](CHATS.md#old-chats-from-other-programs) can come along too.

## Look at the record

Press **Recorded** under an answer. You need an account for that page. In a terminal, `amc session check` checks your newest chat. [Check your records](CHECK_RECORDS.md) explains the result.

## Read on

- [Chat in the browser](NATIVE_STUDIO_TASKS.md), in every detail
- [Chat in the terminal](NATIVE_AGENT_WORKFLOW.md), with all commands
- [Ask one question](ASK.md), also with a file or from a script
- [What AMC knows about you](ABOUT_YOU.md), and how to pause it
- [What an AI was told](WHAT_AN_AI_WAS_TOLD.md) before it answered
