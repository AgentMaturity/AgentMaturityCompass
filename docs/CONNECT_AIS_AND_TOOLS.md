# Connect AIs and tools

An AI answers. A tool lets it do something, for example look into your calendar. You can start with an AI alone.

## Connect an AI

Open **Connections** and choose **Connect an AI**.

| You have | Choose | What it costs |
| --- | --- | --- |
| Ollama, LM Studio or another AI on this computer | **Another AI on this computer** | Nothing. With some models the words go to a company, and AMC says so |
| A ChatGPT plan | **Continue with ChatGPT** | It uses your plan. It works for chats of words, not for work in a folder |
| A key of an AI company | **Paste a key** | You pay the company for what you use |
| No key yet, and you want many AIs | **Connect OpenRouter** | You choose a spending limit there |
| Nothing yet | **Look first, with made-up answers** | Nothing |

A Claude plan works only in Anthropic's own program, Claude Code. AMC can watch Claude Code there. For Claude in AMC you need a key of Anthropic.

An AI on this computer can answer at another address than usual. Press **Type its address** in the same place. An owner signs the address, because it counts for everybody in the folder. In a terminal, choose **Type the address of an AI on this computer** in the first list.

If the folder has a signed list of AIs, check that it includes this AI. Another port on this computer needs no new list. When Chat says the AI moved, ask an owner to [renew the list](CONSOLE.md#which-ais-may-answer).

Paste a key only into the field that asks for one, never into a message. In a terminal:

```sh
amc credentials set ANTHROPIC_API_KEY   # asks for the key and does not show it
amc models list                         # the AIs you can use, with their price
```

## Connect a tool

A tool program is also called an MCP server. On **Connections**, choose **Tool programs**, then **Add a tool program**. In a terminal:

```sh
amc mcp add notion                             # a service that AMC knows
amc mcp add wiki https://mcp.example.com/mcp   # another service on the web
amc mcp add notes -- node server.mjs           # a program on this computer
amc mcp list
```

AMC shows what the program offers. You choose which tools an AI may use and whether it asks you first. When the program changes its tools later, AMC stops it until you look again.

Connect only programs that you trust. A program on this computer runs with your rights. AMC does not put it into a fence.

## Bring what you have

Did you use Claude Code or Codex before? Open the menu under your initials and choose **Bring your things**. AMC first names what this folder has already: hooks, helpers, rules, skills and commands. Below it shows skills, tools and settings that it found and copies what you tick. Nothing changes in the other program.

In a terminal, [`amc bring`](NATIVE_SKILLS.md#everything-at-once-amc-bring) also looks for pi. Review each item before you agree to copy it. Use `amc bring helpers` for Claude Code helpers or `amc mcp bring` for tool programs.

## Watch an assistant that you already use

You can stay in Claude Code or Codex and let AMC write down what they do:

```sh
amc up
amc connect
```

AMC shows the change to the settings of that program before you agree. Watching records steps. It cannot stop them. [Connect an agent](CONNECT.md) says which programs AMC can also hold to your rules.

## Read on

- [Sign in with ChatGPT or use Claude](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md)
- [Every AI route and its options](NATIVE_PROVIDERS.md)
- [Tool programs in every detail](NATIVE_MCP.md)
- [Skills](NATIVE_SKILLS.md): write one, get one, or bring yours
- [Hooks](NATIVE_HOOKS.md): run a small program of your own at a certain moment
- [Use AMC from Zed or JetBrains](ACP.md)
