---
"agent-maturity-compass": minor
---

The AI of a chat with a folder can send out helpers. Switch on **May use helpers** behind the button with the sliders. A helper reads and searches in the folder, several at once, and gives its answer back to the chat. Helpers cannot change anything, and each one has a signed record of its own. Pro sets how many work at the same time and for how long. A new folder has the tool for it in its signed list. No AI gets helpers until a person switches them on. `docs/HELPERS.md` explains it.

The page Folders names the kinds of helper that a folder brings, before you trust it.

While helpers work, the chat shows a line such as **3 helpers work** under the running answer. It opens to each helper with its task, its last step and its time. **Open** shows its steps. **Stop** ends one helper, and the others and the answer go on.

An owner can make kinds of helper under **Settings**, **Helpers and schedules**: a name, when to use it, and the words that say how it works. Three ready ones only read. Each kind is a text file in `.amc/agents`, and it can only take rights away.

`/goal <what should be true>` in the terminal chat works in rounds until the checks of the folder pass. `/goal` alone shows the last goal, and `/goal again` starts it once more. When a file that must stay is not as it was at the start of that goal, AMC asks first and records the answer. `amc agent-loop run` has `--goal-hands-off-taken <path=fingerprint>` for the same.

**From Claude Code** copies the helpers of `.claude/agents`. You see each one first, with what stays behind, for example a mode that never asks.

**Schedules** lets AMC ask an AI at set times: once, every day, on working days, on one day of the week, or every few hours. An owner writes the question, chooses the AI, the last day and how many times, and signs with a password. Each answer becomes a chat. **Ask this at a set time** under a question in a chat opens the same form. Studio starts signed plans while it runs, also without `AMC_DETACHED_TASKS=1`, and the kill switch, a freeze and every limit stop them. A plan that was signed under another table of time zones waits until an owner looked at its times.

**What it did** begins with **Now**: every chat, helper and command in the background that works at this moment. **Stop** ends your own work there, one helper or all of a chat. Home says how many things work now, and `amc status` has a line about it.

An owner can give an agent another name on its page with **Change its name**. The inner name stays, so old records stay with the agent. Pro sets there how long the new notes of this agent last.

**Tests by plan** on the page of an agent lets AMC score it every day or after a change, and run attack tests when an owner chose them. The form says that tests ask the AI and can cost money, and the plan needs a password. A failure writes one signed report, which stands on Home until the tests run without it. AMC refuses a plan for an agent that nobody scored yet, and a stopped agent waits.

The page Schedules lists in Pro **Everything AMC does by itself**: tests by plan, online tests, forecasts, instructions, attack tests of the workspace, audit papers and value, with the last and the next time of each. An owner can pause them there, and the audit log holds who did it. A damaged plan is shown as damaged.

Pro can let the helpers of a chat do more: **Helpers may** has the choice **Do what this chat may do, with the same questions**. The question of a helper stands in the chat with the name of the helper, and in the terminal too. A yes counts for this one step of this one helper, and a no ends only that step. The time of the answer and of the helper stands still while a person thinks. One helper at a time changes files. Helpers now also work in a workspace that asks before every step.

**Watch the score** on the page of an agent warns when a new score is worse. An owner gives three numbers, looks at them as sentences and signs them. AMC compares after each score, also after one that you start yourself. A drop stands once on Home, with both scores, until a later score is above the limits again. It pauses nothing. The message to a place in `.amc/alerts.yaml` holds the name of the agent, both scores and the time.

**Other programs** in the settings under Helpers and schedules, in Pro, is a form for another AI program on this computer that speaks ACP. The owner looks at it first, then signs it with the password. AMC starts it only as long as it is the same program. The list says what happens when the AI of a chat asks for it under the rules of this workspace. `amc acp delegate <name>` gives it a task from the terminal, as before.

**Set-ups for chats** on the page Agents saves an AI with your words, its tools, its steps, its helpers and when it asks, under one name. The owner looks at the entry and signs it. A chat starts with it from that page, from the list of AIs, or with `amc chat --preset "<name>"`. One chat can be stricter than its set-up, not looser. A set-up in `.amc/agents.yaml` can now also say when it asks (`approvalMode`) and how hard the AI thinks (`effort`), and entries without them keep their fingerprint.

When a check of the folder needs a yes in a chat, the question shows its command. Forecasts by plan run each day at the planned time. `amc trust pin-monitor` works after a yes in a folder that AMC set up itself.

sdk-api: `AgentSessionInit` gains two optional fields. `chosenBesideList` names extra tools that a caller brings along and that may stand beside a chosen list of tools. `onComposed` hands a caller the system prompt and the hooks of a session before its first step. Additive and optional.

In a goal, `a` at the first question about a check lets that check run after every round. When the rules ask other people, `/goal` says so before it begins, and a limit in dollars for an AI without a known price stops the goal before it costs anything. The price of a chat says when it stands there without its helpers.
