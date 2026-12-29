<img src="website/og-card.png" width="900" alt="AMC. Put AI agents to work. Keep the evidence." />

# Put AI agents to work. Keep the evidence.

Agent Maturity Compass (AMC) is a free, open-source app for working with AI on your computer.
Chat with an AI, let it work in a folder, or give an agent a job.
You decide what it may do. AMC signs a record of the steps it sees, so you can check later what happened and who said yes.

*Evidence over claims.*

**It is for you** when somebody will ask what your AI did: a client, a colleague, an auditor or you.
It works for one person at a desk and for a firm with rules.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="website/img/chat-dark.webp">
        <img src="website/img/chat.webp" alt="A chat. Somebody asks what a clinic notice leaves out. The answer has a table with three missing things.">
      </picture>
      <p><b>Ask.</b> Chat with an AI on this computer or with one of an AI company.</p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="website/img/chat-asks-dark.webp">
        <img src="website/img/chat-asks.webp" alt="A chat with a folder. The AI wants to write the file letters/anna-berg.txt and shows all of it. The buttons say Yes, once, Yes, and all small changes in this chat, No, and No, because.">
      </picture>
      <p><b>Decide.</b> The AI shows a file before it saves it, and waits for you.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="website/img/a4-start-dark.webp">
        <img src="website/img/a4-start.webp" alt="Question 1 of 5 asks what a new agent should do. A folder beside it fills up with the answers.">
      </picture>
      <p><b>Give an agent a job.</b> Five questions describe the job and its limits.</p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="website/img/a4-project-dark.webp">
        <img src="website/img/a4-project.webp" alt="The rules of an agent. It reads files on its own and asks first before it changes something. Other steps are only tried out.">
      </picture>
      <p><b>Set limits.</b> See what an agent may do on its own and where it asks first.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="website/img/evidence-dark.webp">
        <img src="website/img/evidence.webp" alt="The page Evidence lists what AMC wrote down: an agent asked for approval, and Meera said yes. Beside it stands how strong each kind of record is.">
      </picture>
      <p><b>Look back.</b> See what AMC wrote down, who said yes and how strong each record is.</p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="website/img/leaves-dark.webp">
        <img src="website/img/leaves.webp" alt="The page What leaves. It says that AMC sends nothing to its maker and lists each way out of the computer.">
      </picture>
      <p><b>Know what goes out.</b> One page lists each way out of your computer.</p>
    </td>
  </tr>
</table>

The people and the answers in these pictures are made up. A stand-in for an AI wrote the answers.

## Install

On macOS or Linux, install Git and Node.js 22 or 24 with Corepack. Then run

```sh
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

The installer builds the **public GitHub branch** on your computer and prints the commit it used.
This build reports version 2.0.0 and is not published yet as a package. The older `install.sh` installs release 1.1.1, without the chat described here.
Updating an older folder? [Make and check a copy first](docs/BACKUPS.md#before-you-update). The [update guide](docs/RELEASE_2.0.md) explains how to go back.
For Windows and other ways, see [installation](docs/INSTALL.md). The Windows source installer has not been tested on a real Windows machine yet.

## Three steps

1. **Open the chat.** Open a new terminal in an empty folder and type `amc up`. Open the link that it prints: it leads to the chat in your browser. No account is needed.
2. **Ask a question.** Try “The meeting is on Tuesday at the library. What detail is missing?” AMC asks which AI should answer. Use an AI on your computer, a key of an AI company or your ChatGPT plan. An online AI receives what you send and may charge you. To look around first, choose **Look first, with made-up answers**: that needs no key and costs nothing.
3. **Look at the record.** Type `amc account` in a new terminal in the folder that AMC named, and make your account: a name, a password and the code app of your phone. Then press **Recorded** under the answer to see what AMC wrote down and signed. In a terminal, `amc session check` checks your newest chat. [Check your records](docs/CHECK_RECORDS.md) shows how to check the whole folder.

Prefer the terminal? Type `amc` in any folder and choose an AI from the list. In the chat, `/score` to `/a4` show what AMC knows about your agent, and `/` shows everything. Or type `amc ask --ai ollama/llama3.2 "Your question"` for one answer from an AI on your computer. `amc down` stops AMC.
From your home folder, AMC usually keeps its work in `~/AMC`.
Read on in [your first five minutes](docs/FIRST_FIVE_MINUTES.md), follow [one answer and its record](docs/START_HERE.md#first-recorded-action), or look up [a word you do not know](docs/FIRST_FIVE_MINUTES.md#words-you-will-meet).

**Give an agent a job.** On **Home**, choose **Give an agent a job** and answer five questions. AMC writes a plan and starts nothing.
To see one first, open **More** on Home and choose **Try a guided example**. As the local owner, choose a field and press **Use this example**.

## How it stands beside other tools

| | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| AIs of many companies | Yes | Claude only | Yes, by its settings file | Yes | Yes |
| The plan you pay already | ChatGPT, for chats of words | Claude | ChatGPT | ChatGPT | Not said |
| Commands run inside a fence at the start | Yes, not on Windows | You switch it on | Yes | No | Yes |
| A step can need two different people | Yes | Not said | Not said | No | Not said |
| A signed record that somebody else can check | Yes | Not said | Not said | Not said | Not said |
| Goes on while your computer is off | No | Yes | Yes | On another computer of yours | No |
| Go on from your phone | No | Yes | Yes | Partly | On a server of yours |

“Not said” means that the pages read on 24 December 2026 do not mention it.
[The full table](docs/HOW_AMC_COMPARES.md) has 38 questions, the official page behind each cell, and a list of what AMC lacks.

## What AMC cannot do

- It cannot tell you that an answer is right. A valid signature shows who signed a record and that nobody changed it since. It does not show that the work was correct, safe or legal.
- It records only what reaches it. A program that AMC only watches reports its own steps, and AMC cannot stop it there.
- Guardrail text detectors use pattern checks. Accuracy not measured.
- The examples were drafted by AI. No expert has checked them, and they are not legal advice.

## Read on

| You want to | Read |
|---|---|
| Chat with an AI | [Chat with an AI](docs/CHAT_WITH_AN_AI.md) |
| Let an AI work in a folder | [Work in a folder](docs/WORK_IN_A_FOLDER.md) |
| Bring over skills, commands or helpers | [Review them with `amc bring`](docs/NATIVE_SKILLS.md#everything-at-once-amc-bring) |
| Work towards a goal or ask an AI at set times | [Helpers and schedules](docs/HELPERS.md) |
| Continue a long chat | [What the AI remembers](docs/CHATS.md#when-the-ai-runs-out-of-room) |
| Use a key, a plan, tools or skills | [Connect AIs and tools](docs/CONNECT_AIS_AND_TOOLS.md), [sign in with ChatGPT or use Claude](docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) |
| Say what an AI may do | [Give an AI rules](docs/GIVE_RULES.md) |
| Give an agent a job, with people who check it | [Build an agent](docs/BUILD_AN_AGENT.md) |
| Show somebody what an agent did | [Show an auditor](docs/SHOW_AN_AUDITOR.md), [check your records](docs/CHECK_RECORDS.md) |
| Run AMC for a firm | [Run AMC for a firm](docs/RUN_AMC_FOR_A_FIRM.md) |
| Watch Claude Code or Codex | [Connect an agent](docs/CONNECT.md) |
| Find out how mature an agent is | [After the first score](docs/AFTER_FIRST_SCORE.md) |
| Use it from your own program | [SDK](docs/NATIVE_SDK.md) |
| Find a command | [Commands by job](docs/COMMANDS_BY_JOB.md), [all commands](docs/CLI_COMMAND_INVENTORY.md) |
| Repair something | [Troubleshooting](docs/TROUBLESHOOTING.md#first-run-problems), or type `amc doctor` |
| See every guide | [Index](docs/INDEX.md) |

[Industry Packs](docs/DOMAIN_PACKS.md) offer questions by field. Industry Packs are free. A checkout is not available, because there is nothing to buy.

**Desktop apps.** The macOS and Windows launcher apps install the included package in a version-pinned per-user runtime.
Apple has not checked the Mac app (it is not notarized), and nobody has started the Windows one on a real Windows computer yet. [Read the desktop guide](docs/DESKTOP_PACKAGES.md) first.

## Take part

[![Published release](https://img.shields.io/github/v/release/AgentMaturity/AgentMaturityCompass)](https://github.com/AgentMaturity/AgentMaturityCompass/releases)
[![Test source files](https://img.shields.io/badge/test%20source%20files-4%2C077-blue)](https://github.com/AgentMaturity/AgentMaturityCompass/actions/workflows/ci.yml)

```sh
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to change AMC and how to add checks, questions and adapters.
The project has <!-- amc:count:testFiles -->4,077<!-- /amc:count --> test source files. [CI shows their results](https://github.com/AgentMaturity/AgentMaturityCompass/actions/workflows/ci.yml).
Found a security problem? [Tell the project in private](SECURITY.md#responsible-disclosure).

## License

[MIT](LICENSE)
