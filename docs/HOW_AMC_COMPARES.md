# AMC beside Claude, Codex, pi and DeepSeek Harness

Five programs let an AI chat with you and work in your files. This page puts 38 questions that people ask beside each other, so you can see what fits you. It also says what AMC lacks.

## How to read it

- **Claude** means Claude Code and the Claude apps. **Codex** means the terminal program and the app of OpenAI. **pi** is version 1.11.0, and **Pi Roam** is its app for a browser and a computer. **DeepSeek Harness** is version 0.4.0-alpha.1. **AMC** is the source code that this page belongs to.
- Every cell about another program links to an official page or file of its maker. All of them were read on **24 December 2026**. Cells that were read on another day say so.
- **Not said** means that the linked pages do not mention it. The program may still have it.
- Nobody started the other four programs for this page. The cells repeat what their makers write.
- The cells about AMC were checked in its code on 29 December 2026. They link to the guide that shows how.
- These programs change every week. If a cell is wrong, [tell the project](https://github.com/AgentMaturity/AgentMaturityCompass/issues), please with the page that says so.

## Start

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| What does it cost? | The program is free, under the [MIT licence](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/LICENSE). You pay the AI company that you choose. An AI on your computer costs nothing per question. | A Claude plan, or a key that is paid by use. [Sign-in][c-auth] | A ChatGPT plan, or a key that is paid by use. [Sign-in][x-auth] | Free, MIT licence. You pay the AI company. [Project][p-repo], read 23 December | Free, MIT licence. You pay the AI company. [Project][d-repo], read 23 December |
| Can I start without an account of the maker? | Yes. Try it with made-up answers, take an AI on your computer, or use a key. [How](FIRST_FIVE_MINUTES.md) | No. It wants a Claude account, or a key of Anthropic or of a cloud company. [Sign-in][c-auth] | No for the AIs of OpenAI. It wants a ChatGPT account or a key. [Sign-in][x-auth] | Yes, with a key of an AI company or an AI on your computer. [AI companies][p-providers] | Yes, with a key. [AI companies][d-providers] |
| Where does it run? | In your browser and in the terminal, on a Mac and on Linux. A Mac app can be built. The starters for Windows and Linux are built and were not tried on such a computer yet. [How](DESKTOP_PACKAGES.md) | Terminal, and an app for Mac and Windows. [App][c-desktop] | Terminal, and an app. The [Windows app][x-windows] and the early [Linux app][x-linux] have pages of their own. | Terminal. [Pi Roam][p-roam] is an app and a page in the browser, also for Windows 11. | Browser, and an app for Mac, Windows and Linux. [App][d-desktop]. Its terminal program [has no chat][d-cli]. |
| Can I use it in my language? | Its buttons and pages are in English. The AI can answer in your language. | Yes, eleven languages on the web. [Languages][c-lang] | Not said. [Settings][x-settings] | Pi Roam: eight languages. [Pi Roam][p-roamrepo] | Yes, eight languages. [Languages][d-lang] |
| How does it get a new version? | When you ask, with `amc update` or on the page. After your yes it also looks once a week and tells you. It names the command and installs nothing by itself. [How](INSTALL.md) | By itself, in the background. You can switch that off. [Updates][c-setup], read 25 December | It looks when it starts. `codex update` installs the new version. [Settings file][x-reference], [commands][x-commands], read 25 December | It looks when it starts. `pi update` installs the new version. [Command line][p-cli], [names][p-env], read 25 December | Not said. [Project][d-repo], [all settings][d-catalog], read 25 December |

## Choose an AI

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| Can I use AIs of many companies? | Yes: ten companies with a key, or the address of your own server. A chat can go on with the AI of another company, in a copy with its steps, or of its words where the steps cannot go along. [How](NATIVE_PROVIDERS.md) | Claude only, from Anthropic or through a cloud company. [AIs][c-model] | OpenAI, and other companies that you write into its settings file. [Settings file][x-advanced] | Yes, more than 30 names of keys. You can change in the middle of a chat. [AI companies][p-providers] | Yes, DeepSeek and others. You can change in the middle of a chat. [AI companies][d-providers] |
| Can I use the plan that I pay already? | ChatGPT plan: yes, for chats of words, without tools. Claude plan: only inside Claude Code, which AMC can watch. [How](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) | Claude plan: yes. [Sign-in][c-auth] | ChatGPT plan: yes. [Prices][x-pricing] | ChatGPT plan: yes. Other plans stand on its page. [Plans][p-plans] | Not said. [AI companies][d-providers] |
| Can the AI run on my computer? | Yes, with Ollama, LM Studio, llama.cpp or vLLM. [How](NATIVE_PROVIDERS.md) | Not said. [AIs][c-model] | Yes. [Settings file][x-advanced] | Yes, with llama.cpp and by address. [llama.cpp][p-llama] | Yes, by address. [AI companies][d-providers] |
| Can two AIs answer the same question side by side? | Yes, on the page and with `amc ask --also`. You take one answer. [How](ASK.md) | Not said. [Terminal][c-interactive], [app][c-desktop] | Not said. [Commands][x-commands], [asking][x-prompting] | Not said. [Use][p-usage] | Not said. [Chat page][d-chat] |

## Ask and read

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| Can it search the web? | Yes, with a key of Anthropic or OpenAI. That key can search for every other AI too, or an owner names a search server of your own. [How](STUDIO.md#a-search-service-for-every-ai) | Yes. [Tools][c-tools] | Yes. [Web search][x-web] | Not said. [Commands][p-slash], [settings][p-settings] | Yes. [Web search][d-web] |
| Can it research a question and write a report? | Yes. It writes a plan, you change it, and the report names its sources. In the terminal: `/research`. | Yes, in the app. [Research][c-research] | Yes, with a ChatGPT account. [Web search][x-web] | Not said. [Use][p-usage] | Not said. [All settings][d-catalog] |
| Can I give it a PDF, a Word file or a table? | Yes. Words of Word, Excel, PowerPoint, OpenDocument and PDF files go along with every AI. An AI that reads PDF gets the whole PDF. | Yes. [Files][c-files] | Yes. [Asking][x-prompting] | Partly. Pi Roam takes files up to 25 MB. [Pi Roam][p-roamrepo] | Yes. [Chat page][d-conversation] |
| Can it make pictures? | Yes, with a key of OpenAI. You see the price first. | Not said. [Tools][c-tools] | Yes. [Pictures][x-pictures] | Partly, with some AIs. [AIs][p-models] | Not said. [AI companies][d-providers] |
| Can I speak with it? | Partly. It reads answers aloud with the voice of your computer. You cannot speak your question yet. | Yes. [Voice][c-voice] | Yes. [Voice][x-voice] | Not said. [Settings][p-settings] | With add-ons that are experiments. [Speaking][d-voice], [reading aloud][d-aloud], read 25 December |
| Does it remember me? | Yes, the lines that you allow. You can read, change and delete each one. [How](ABOUT_YOU.md) | Yes. [Memory][c-memory] | Yes, after you switch it on. [Memories][x-memory] | Not said. It reads files with your instructions. [Settings][p-config] | With a memory server that you add. [Memory][d-memory] |

## Work in a folder

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| Does it ask before a command or a change? | Yes, in a chat with a folder. After one signature, commands that only look run without a question. A person who works alone can allow small changes, or all commands, for one chat. What deletes, moves or sends still asks. [How](APPROVALS.md) | Yes, as you choose. In one of the ways to work a second AI answers for you. [Ways to work][c-modes] | Inside its fence it does not ask. To leave the fence it asks you or a second AI. [Approvals][x-approvals] | No. [Safety][p-security] | When a command wants to leave its fence. [Choices][d-presets] |
| Is there a fence around commands at the start? | Yes on a Mac, and on Linux with Bubblewrap. An earlier build passed on Ubuntu 24.04. The parts added since were not tried on Linux yet. On Windows AMC runs no commands of an AI. [How](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SANDBOX.md) | You switch it on with `/sandbox`. On Windows it needs WSL2. [Fence][c-sandbox] | Yes, also on Windows. [Approvals][x-approvals] | No. A guide shows how to use a container. [Containers][p-container] | Yes. [Fence][d-sandbox] |
| Can I see what changed, and put it back? | Yes: **What changed** on the page, `/diff` and `/rewind` in the terminal. You put back all files, one file, or the chat too. It covers what the AI changed with its file tools, not what a command did. [How](WORK_IN_A_FOLDER.md#see-what-changed-and-take-it-back) | Yes, `/rewind`. [Going back][c-rewind] | Yes, through Git, in the app. [Changes][x-review] | An example to build it yourself. [Add-ons][p-extensions] | You see the changes of an answer. [Changes][d-changes] Putting back is [an experiment][d-forge]. |
| Can several chats work in copies of their own (Git worktrees)? | Yes, on a Mac and on Linux. The AI reads and changes files there, and you take its changes over. It runs no commands in a copy. [How](WORK_IN_A_FOLDER.md#work-in-a-copy-of-the-folder) | Yes. [Worktrees][c-worktrees] | Yes. [Worktrees][x-worktrees] | Not said. [Use][p-usage] | An experiment. [Worktrees][d-worktree], read 25 December |
| Does it know my code through a language server? | No. It searches the files. | Yes, with a plugin. [Tools][c-tools] | Not said. [Settings file][x-reference] | Not said. [Add-ons][p-extensions] | Yes, after some set-up. [Language servers][d-lsp] |
| Can it review a change or a pull request? | `amc review` looks at your changes. A file for GitHub is ready and was not tried on GitHub yet. An owner can also send a branch from AMC. That was tried with a server on this computer, not with GitHub. [How](REVIEW.md) | Yes, also on GitHub. [Review][c-review] | Yes, also on GitHub. [GitHub][x-github] | Not said. [Use][p-usage] | On GitHub as an experiment. [GitHub review][d-review] |
| Does it work in my editor? | In Zed and JetBrains with `amc editor`. For VS Code there is an add-on that you build yourself. [How](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EDITOR_EXTENSION.md) | Yes: [VS Code][c-vscode] and [JetBrains][c-jetbrains] | Yes. [Editors][x-ide] | Not said. [Connecting programs][p-cliint] | Zed and others by hand. [ACP][d-acp] |

## Let it work alone

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| Can it send out helpers? | Yes, up to eight at the same time. You can also hand a task to Codex or another program. [How](HELPERS.md) | Yes. [Helpers][c-agents] | Yes. [Helpers][x-agents] | An example to build it yourself. [Add-ons][p-extensions] | Yes, up to eight at the same time. [Helpers][d-agents] |
| Can it work until a goal is reached? | Yes, on the page and in the terminal with `/goal`. AMC runs your checks after each round, and the goal counts only when they pass. [How](HELPERS.md#work-towards-a-goal-in-a-chat) | Yes. [Goals][c-goal] | Yes. [Long work][x-long] | Not said. [Use][p-usage] | Yes. [Goals][d-goal] |
| Can it ask at set times? | Yes, while AMC runs. You sign the plan, and it may read the files of the folder when you allow that. It ends after 32 times at most. [How](HELPERS.md#ask-an-ai-at-set-times) | Yes. [Set times][c-schedule] | Yes. [Automations][x-automations] | Not said. [Use][p-usage] | Yes. [Set times][d-schedule] |
| Does it go on while my computer is off? | No. AMC runs on your computer or on a server of yours. | Yes, on the computers of Anthropic. [Routines][c-routines] | Yes, on the web. [Automations][x-automations] | On another computer of yours. [Pi Roam][p-roam] | No. [Set times][d-schedule] |
| Can I go on from my phone? | No. The page is made for a computer. | Yes. [Remote control][c-remote] | Yes. [Other devices][x-remote] | Partly, with Pi Roam. [Pi Roam][p-roam] | In a browser, when you put it on a server. [Server][d-deploy] |

## Connect things

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| Can I add tools (MCP servers)? | Yes, with `amc mcp add` or on the page. You allow each tool by name. Seven services stand ready. [How](NATIVE_MCP.md) | Yes. [MCP][c-mcp] | Yes. [MCP][x-mcp] | Yes. [MCP][p-mcp] | Yes, with a form that is an experiment. [Connectors][d-connectors] |
| Can it use a browser, or my mouse and keys? | No, not by itself. You can add an MCP server for a browser. | Yes. [App][c-desktop], [Chrome][c-chrome] | Yes. [Browser][x-browser], [computer][x-computer] | A browser, with an MCP server. [MCP][p-mcp] | Mouse and keys on a Mac and on Windows: yes. [Computer][d-computer] A browser: an experiment. [Browser][d-browser] Both read 25 December |
| Are there skills, hooks and add-ons? | Yes. You read and accept each one before it runs. The skills of a folder work once you trust that folder. There is no shop for them. [Hooks](NATIVE_HOOKS.md), [add-ons](NATIVE_EXTENSIONS.md) | Yes, with places to find more. [Skills][c-skills], [hooks][c-hooks], [plugins][c-plugins] | Yes. [Skills][x-skills], [hooks][x-hooks], [plugins][x-plugins] | Yes, with a list to choose from. [Skills][p-skills], [list][p-packages] | Yes, with a page for plugins and, as an experiment, lists to choose from. [Lists][d-market], read 25 December |
| Can my own program use it? | Yes, from TypeScript and Python, and with `amc ask --json`. [How](NATIVE_SDK.md) | Yes, TypeScript and Python. [Agent SDK][c-sdk] | Yes, TypeScript and Python. [SDK][x-sdk] | Yes, TypeScript. [SDK][p-sdk] | Yes, also from Python. [Python][d-python], read 25 December |

## Rules and records

| Question | AMC | Claude | Codex | pi | DeepSeek Harness |
|---|---|---|---|---|---|
| Can a step need the yes of two different people? | Yes. The rule is signed, and each person says yes with a sign-in of their own. [How](DUAL_CONTROL_APPROVALS.md) | Not said. [Permissions][c-permissions] | Not said. [Approvals][x-approvals] | No. It does not ask. [Safety][p-security] | Not said. [Approvals][d-approval] |
| Can a company set rules that nobody loosens? | Yes, with one signed file, on a Mac and on Linux. [How](MANAGED_POLICY.md) | Yes. [Company rules][c-managed] | Yes. [Company rules][x-managed] | Partly, for Pi Roam. [Pi Roam][p-roamrepo] | Not said. [All settings][d-catalog] |
| Can it stop at a price? | Yes, for one chat and for a month, in dollars. It stops after the step that passes the limit. [How](BUDGETS.md) | Yes, in work without a screen. [Commands][c-cli] | A number of tokens for a goal. [Settings file][x-reference] | Not said. [Settings][p-settings] | Not said. [All settings][d-catalog] |
| Is there a signed record that somebody else can check? | Yes. It holds each step and who said yes. `amc session verify-export` checks a saved chat without a connection. [How](CHATS.md#save-a-chat) | Not said. Events can go to a log server. [Watching][c-monitoring] | Not said. Events can go to a log server. [Settings file][x-advanced] | Not said. It can print events as JSON. [JSON][p-json] | Not said. It keeps a log of approvals. [Approvals][d-approval] |
| Can I see what leaves my computer? | Yes, on one page and with `amc leaves`: each way out, and what went out in the last 30 days. AMC sends nothing to its maker. [How](WHAT_LEAVES.md) | A guide lists it. With a Claude account, numbers about use go to Anthropic until you switch them off. [Data][c-data], read 25 December | The settings file has a switch for numbers about use. [Settings file][x-reference], read 25 December | Numbers about use are shared only when you switch that on. [Settings][p-settings], read 25 December | The settings name numbers about use. A chat goes along only with feedback that you send. [All settings][d-catalog], read 25 December |
| Can I stop every agent at once? | Yes, with a reason. Only an owner opens the work again. A program that AMC only watches goes on. [How](CONSOLE.md) | It has a command for work in the background. [Agents][c-agentview] | It has a command for work in the background. [Commands][x-commands] | Not said. [Use][p-usage] | Not said. [All settings][d-catalog] |
| Can I share a chat with a link? | No, AMC has no server for it. You save a file, and the file shows if somebody changed it. An answer or a whole chat can also be a Word file. [How](CHATS.md#save-a-chat) | Yes. [Sharing][c-share] | Not said for Codex. [Commands][x-commands] | Yes, `/share`. [Commands][p-slash] | An experiment. [Sharing][d-share], read 25 December |

## What AMC is made for

The tables show three things that the linked pages of the other four do not mention:

- A step can need the yes of two different people, each with a sign-in of their own.
- Each step stands in a signed record, and another person can [check it](STANDALONE_VERIFIER.md) with a small program of its own, without a connection.
- Two AIs can answer the same question side by side, and you take one answer.

Two more things are a job of their own, so nobody compared them here:

- [Checks of an agent](AFTER_FIRST_SCORE.md) turn records into a level from L0 to L5, with a list of what is missing.
- AMC can [watch Claude Code and Codex](CONNECT.md) from outside, and put their reports into the same record.

A valid signature shows who signed a record and that nobody changed it since. It does not say that an answer is right.

## What AMC lacks

- A finished package of this version. You build it from the source with one command.
- A Windows or Linux app that somebody tried on a real computer, and commands of an AI on Windows.
- Work on somebody else's computers while yours is off, and a page for phones.
- Its own hand on a browser, a mouse and a keyboard.
- Speaking a question, and pages in other languages than English.
- Language servers, and commands in a Git copy of the folder.
- A Claude plan inside AMC. Anthropic lets it work in its own programs.

## Which one fits

- You work alone in the terminal and want a small program that you shape yourself: read about [pi][p-docs].
- You pay for Claude or ChatGPT already and want work to go on while your computer is off: read about [Claude Code][c-docs] or [Codex][x-docs].
- You want DeepSeek with an app and many settings, and an early version is fine: read about [DeepSeek Harness][d-repo].
- Somebody will ask what the AI did and who allowed it, or you want AIs of many companies under one set of rules: [start with AMC](START_HERE.md).

You can also use two of them. AMC can [watch Claude Code or Codex](CONNECT.md) while you work there as usual.

[c-docs]: https://code.claude.com/docs/en/overview
[c-setup]: https://code.claude.com/docs/en/setup
[c-data]: https://code.claude.com/docs/en/data-usage
[c-auth]: https://code.claude.com/docs/en/authentication
[c-desktop]: https://code.claude.com/docs/en/desktop
[c-lang]: https://support.claude.com/en/articles/10769299
[c-model]: https://code.claude.com/docs/en/model-config
[c-interactive]: https://code.claude.com/docs/en/interactive-mode
[c-tools]: https://code.claude.com/docs/en/tools-reference
[c-research]: https://support.claude.com/en/articles/11088861
[c-files]: https://support.claude.com/en/articles/12111783
[c-voice]: https://support.claude.com/en/articles/11101966
[c-memory]: https://code.claude.com/docs/en/memory
[c-modes]: https://code.claude.com/docs/en/permission-modes
[c-sandbox]: https://code.claude.com/docs/en/sandboxing
[c-rewind]: https://code.claude.com/docs/en/checkpointing
[c-worktrees]: https://code.claude.com/docs/en/worktrees
[c-review]: https://code.claude.com/docs/en/code-review
[c-vscode]: https://code.claude.com/docs/en/vs-code
[c-jetbrains]: https://code.claude.com/docs/en/jetbrains
[c-agents]: https://code.claude.com/docs/en/sub-agents
[c-goal]: https://code.claude.com/docs/en/goal
[c-schedule]: https://code.claude.com/docs/en/desktop-scheduled-tasks
[c-routines]: https://code.claude.com/docs/en/routines
[c-remote]: https://code.claude.com/docs/en/remote-control
[c-mcp]: https://code.claude.com/docs/en/mcp
[c-chrome]: https://code.claude.com/docs/en/chrome
[c-skills]: https://code.claude.com/docs/en/skills
[c-hooks]: https://code.claude.com/docs/en/hooks
[c-plugins]: https://code.claude.com/docs/en/plugins/install
[c-sdk]: https://code.claude.com/docs/en/agent-sdk/overview
[c-permissions]: https://code.claude.com/docs/en/permissions
[c-managed]: https://code.claude.com/docs/en/server-managed-settings
[c-cli]: https://code.claude.com/docs/en/cli-reference
[c-monitoring]: https://code.claude.com/docs/en/monitoring-usage
[c-agentview]: https://code.claude.com/docs/en/agent-view
[c-share]: https://code.claude.com/docs/en/share-sessions
[x-docs]: https://learn.chatgpt.com/docs/codex
[x-auth]: https://learn.chatgpt.com/docs/auth
[x-windows]: https://learn.chatgpt.com/docs/windows/windows-app
[x-linux]: https://learn.chatgpt.com/docs/linux/linux-app
[x-settings]: https://learn.chatgpt.com/docs/reference/settings
[x-advanced]: https://learn.chatgpt.com/docs/config-file/config-advanced
[x-reference]: https://learn.chatgpt.com/docs/config-file/config-reference
[x-pricing]: https://learn.chatgpt.com/docs/pricing
[x-commands]: https://learn.chatgpt.com/docs/developer-commands
[x-prompting]: https://learn.chatgpt.com/docs/prompting
[x-web]: https://learn.chatgpt.com/docs/web-search
[x-pictures]: https://learn.chatgpt.com/docs/image-generation
[x-voice]: https://learn.chatgpt.com/docs/features/voice
[x-memory]: https://learn.chatgpt.com/docs/customization/memories
[x-approvals]: https://learn.chatgpt.com/docs/agent-approvals-security
[x-review]: https://learn.chatgpt.com/docs/code-review
[x-worktrees]: https://learn.chatgpt.com/docs/environments/git-worktrees
[x-github]: https://learn.chatgpt.com/docs/third-party/github
[x-ide]: https://learn.chatgpt.com/docs/codex/ide
[x-agents]: https://learn.chatgpt.com/docs/agent-configuration/subagents
[x-long]: https://learn.chatgpt.com/docs/long-running-work
[x-automations]: https://learn.chatgpt.com/docs/automations
[x-remote]: https://learn.chatgpt.com/docs/remote-connections
[x-mcp]: https://learn.chatgpt.com/docs/extend/mcp
[x-browser]: https://learn.chatgpt.com/docs/browser
[x-computer]: https://learn.chatgpt.com/docs/computer-use
[x-skills]: https://learn.chatgpt.com/docs/build-skills
[x-hooks]: https://learn.chatgpt.com/docs/hooks
[x-plugins]: https://learn.chatgpt.com/docs/plugins
[x-sdk]: https://learn.chatgpt.com/docs/codex-sdk
[x-managed]: https://learn.chatgpt.com/docs/enterprise/managed-configuration
[p-docs]: https://docs.earendil.com/pi/latest
[p-cli]: https://docs.earendil.com/pi/latest/cli
[p-env]: https://docs.earendil.com/pi/latest/environment-variables
[p-repo]: https://github.com/earendil-works/pi
[p-providers]: https://docs.earendil.com/pi/latest/providers
[p-roam]: https://docs.earendil.com/pi/latest/roam
[p-roamrepo]: https://github.com/earendil-works/pi/blob/906b29b89b027b56a5c9b5234ab01f23de399835/apps/roam/README.md
[p-plans]: https://docs.earendil.com/pi/latest/subscriptions
[p-llama]: https://docs.earendil.com/pi/latest/llama-cpp
[p-usage]: https://docs.earendil.com/pi/latest/usage
[p-slash]: https://docs.earendil.com/pi/latest/slash-commands
[p-settings]: https://docs.earendil.com/pi/latest/settings
[p-models]: https://docs.earendil.com/pi/latest/models-configuration
[p-config]: https://docs.earendil.com/pi/latest/configuration
[p-security]: https://docs.earendil.com/pi/latest/security
[p-container]: https://docs.earendil.com/pi/latest/containerization
[p-extensions]: https://docs.earendil.com/pi/latest/extensions
[p-cliint]: https://docs.earendil.com/pi/latest/cli-integration
[p-mcp]: https://docs.earendil.com/pi/latest/mcp
[p-skills]: https://docs.earendil.com/pi/latest/skills
[p-packages]: https://pi.dev/packages
[p-sdk]: https://docs.earendil.com/pi/latest/sdk
[p-json]: https://docs.earendil.com/pi/latest/json
[d-repo]: https://github.com/deepseek-ai/deepseek-harness
[d-catalog]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/config-catalog.md
[d-voice]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/client-ui-voice-input/README.md
[d-aloud]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/client-ui-read-aloud/README.md
[d-worktree]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/worktree/README.md
[d-computer]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/computer-use.md
[d-browser]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/browser-use-playwright-mcp/README.md
[d-market]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/plugin-market.md
[d-python]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/python-sdk.md
[d-share]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/liveshare/README.md
[d-providers]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/providers.md
[d-desktop]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/apps/desktop/README.md
[d-cli]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/apps/cli/README.md
[d-lang]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/client/locale/README.md
[d-chat]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/client/ui-chat/README.md
[d-conversation]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/client/ui-conversation/README.md
[d-web]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/client/ui-settings-web-search/README.md
[d-memory]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/mcp-memory.md
[d-presets]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/subsystems/permission-presets.md
[d-sandbox]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/subsystems/sandbox.md
[d-changes]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/deliverables/workspace-changes/README.md
[d-forge]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/client-ui-forge/README.md
[d-lsp]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/lsp/tool-lsp/README.md
[d-review]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/github-review.md
[d-acp]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/acp/acp/README.md
[d-agents]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/subagent/tool-subagent/README.md
[d-goal]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/goal/goal/README.md
[d-schedule]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/schedule.md
[d-deploy]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/user/guide/public-deployments.md
[d-connectors]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/client-ui-connectors/README.md
[d-approval]: https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/docs/subsystems/approval.md
