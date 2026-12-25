# Give an AI rules

A rule says what an AI may do by itself, what it asks first, and what it never does. AMC looks at the rules before each step that goes through AMC. It cannot stop a program that it only watches.

## See the rules

Open the menu under your initials, choose **Settings**, then **What an AI may do**. Six lines say what counts in this folder: read files, change files, run commands, open web pages, ask helpers, use tool programs. In a terminal, `amc rules show` prints the same.

A new folder begins like this:

- An AI reads files without a question. Files that usually hold keys stay closed, for example `.env`.
- One person says yes before it changes a file.
- Commands and web pages are off.

## Try a rule before you need it

Write a command, a file or a web address under **Would this run?** and press **Look**. AMC says **Yes**, **It asks first** or **Never**, and which rule decided. Nothing starts.

```sh
amc rules try git push
```

## Change a rule

Only an owner changes rules. AMC first shows what changes and what becomes less strict. Then the owner signs.

| You want | On the page | In a terminal |
| --- | --- | --- |
| Never run a command | **Which commands**, **Never runs** | `amc rules never "git push"` |
| Always ask before a command | **Always asks** | `amc rules ask "npm publish"` |
| Run one command without a question | **Runs without a question** | `amc rules allow "npm test"` |
| Close more files | **Secret files**, **Close more files** | |
| Let an AI open a web site | **Which sites** | |
| Bring rules from Claude Code or Codex | **Bring rules from Claude Code or Codex** | `amc rules bring <file>` |

The rules about commands need a folder in which agents may run commands. In a new folder commands are off: choose **Let agents run commands** first. [Let an AI work in a folder](WORK_IN_A_FOLDER.md#commands) says how.

A command that starts with the words of a **Never** rule does not run, also behind `sudo` or `&&`. AMC does not see what a script does inside.

## Stricter rules for one agent

Open **Agents**, choose the agent and open **Rules**. You can make it stricter than the folder, never looser: fewer kinds of steps, a smaller number a day, or one folder only.

## Limits for a day, and who says yes

Open the menu under your initials and choose **House rules**. There you set how many questions, tokens, changes and commands an agent may use in a day, and how many people have to say yes to each kind of step.

## Stop everything

Choose **Stop every agent** in the same menu. A step that already runs may still finish. **Open work again** ends the stop.

## Read on

- [All rules and what they cover](GOVERNOR.md)
- [Approvals](APPROVALS.md)
- [Limits for a day](BUDGETS.md)
- [The fence around commands](SANDBOX.md)
- [Two people for one step](DUAL_CONTROL_APPROVALS.md)
- [Rules for every computer of a firm](MANAGED_POLICY.md)
